import io
import json
import pathlib
import struct
import sys
import threading
import unittest
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(pathlib.Path(__file__).parent))
from host import Session, Handler, read_message, MAX_FRAME


class Chunked(io.BytesIO):
    def read(self, size=-1):
        return super().read(min(size, 2))


class HostTests(unittest.TestCase):
    def test_partial_native_frames_and_unicode(self):
        body=json.dumps({'text':'测试'}).encode()
        self.assertEqual(read_message(Chunked(struct.pack('<I',len(body))+body)),{'text':'测试'})

    def test_eof_and_oversized_frames(self):
        self.assertIsNone(read_message(io.BytesIO(b'')))
        with self.assertRaises(ValueError):read_message(io.BytesIO(struct.pack('<I',MAX_FRAME+1)))

    def test_ready_and_acknowledgement(self):
        session=Session(io.BytesIO());session.receive({'type':'ready'})
        sent=[]
        def send(obj):
            sent.append(obj)
            if obj['type']=='focus':session.receive({'type':'result','id':obj['id'],'result':{'kind':'focused','tabId':'10'}})
        session.send=send
        self.assertEqual(session.focus({'tabId':'10'})['kind'],'focused')
        self.assertEqual(session.jobs,{})

    def test_timeouts_cancel_and_never_allow_uncertain_retries(self):
        session=Session(io.BytesIO());session.ready=True;sent=[];session.send=sent.append
        result=session.focus({'tabId':'10'},timeout=.01)
        self.assertFalse(result['allowFallback']);self.assertEqual(sent[-1]['type'],'cancel');self.assertEqual(session.jobs,{})

    def test_requests_delayed_beyond_client_deadline_never_dispatch(self):
        session=Session(io.BytesIO());session.ready=True;sent=[];session.send=sent.append
        result=session.focus({'tabId':'10'},expires_at=1)
        self.assertEqual(result['reason'],'expired_before_dispatch');self.assertEqual(sent,[])

    def test_wrong_tab_acknowledgement_is_rejected(self):
        session=Session(io.BytesIO());session.ready=True
        session.send=lambda obj:session.receive({'type':'result','id':obj['id'],'result':{'kind':'focused','tabId':'99'}})
        self.assertEqual(session.focus({'tabId':'10'})['reason'],'invalid_ack')

    def test_only_favorite_entry_hints_can_acknowledge_a_re_resolved_focus(self):
        base={'version':1,'url':'https://example.test/app','entryURL':'https://example.test/app','entryId':'app','entryHint':True,'tabId':'10'}
        for payload,request,expected in [(base,'focus','focused'),(base,'recent_focus','failed'),
            ({**base,'entryHint':False},'focus','failed'),({**base,'url':base['url']+'/specific'},'focus','failed')]:
            session=Session(io.BytesIO());session.ready=True
            session.send=lambda obj:session.receive({'type':'result','id':obj['id'],'result':{'kind':'focused','tabId':'11','matchType':'entry-unique'}})
            self.assertEqual(session.focus(payload,request_type=request)['kind'],expected)


    def test_disconnected_request_wakes_waiter_without_automatic_retry(self):
        session=Session(io.BytesIO());session.ready=True
        session.send=lambda obj:session.disconnect()
        self.assertFalse(session.focus({'tabId':'10'})['allowFallback'])

    def test_idless_resolution_requires_an_explicit_verified_match_ack(self):
        for match in ['resolved-url','gmail-mailbox','grafana-dashboard','entry-bound','entry-exact','entry-unique',None]:
            session=Session(io.BytesIO());session.ready=True
            session.send=lambda obj:session.receive({'type':'result','id':obj['id'],'result':{'kind':'focused','tabId':'10','matchType':match}})
            result=session.focus({'version':1,'url':'https://mail.google.com/mail/u/0/#inbox'})
            self.assertEqual(result['kind'],'focused' if match else 'failed')

    def test_timeout_preserves_the_last_browser_phase(self):
        session=Session(io.BytesIO());session.ready=True
        def send(obj):
            if obj['type']=='focus':
                session.receive({'type':'progress','id':obj['id'],'stage':'received'})
                session.receive({'type':'progress','id':obj['id'],'stage':'select_tab'})
        session.send=send
        result=session.focus({'tabId':'10'},timeout=.01)
        self.assertEqual(result['reason'],'timeout')
        self.assertEqual(list(result['progressMs']),['received','select_tab'])
        self.assertFalse(result['allowFallback'])

    def test_entry_candidate_request_uses_the_read_only_message_type(self):
        session=Session(io.BytesIO());session.ready=True;sent=[]
        def send(obj):
            sent.append(obj)
            session.receive({'type':'result','id':obj['id'],'result':{'kind':'entries','targets':[]}})
        session.send=send
        self.assertEqual(session.focus({},request_type='entries')['kind'],'entries')
        self.assertEqual(sent[0]['type'],'entries')

    def test_ambiguous_entry_uses_a_nonfallback_status(self):
        handler=object.__new__(Handler)
        body=json.dumps({'version':1,'url':'https://example.test/team/issues'}).encode()
        handler.path='/focus';handler.headers={'Content-Length':str(len(body))};handler.rfile=io.BytesIO(body)
        result={'kind':'failed','reason':'ambiguous_entry','allowFallback':False}
        handler.server=SimpleNamespace(session=SimpleNamespace(focus=lambda *a,**kw:result))
        replies=[];handler.respond=lambda code,value:replies.append((code,value))
        with patch('host.log_record'):handler.do_POST()
        self.assertEqual(replies,[(422,result)])

    def test_scope_constraints_block_without_fallback_and_invalid_requests_are_safe(self):
        handler=object.__new__(Handler);replies=[]
        result={'kind':'failed','reason':'entry_scope_constraints','allowFallback':False,'candidateCount':2}
        handler.server=SimpleNamespace(session=SimpleNamespace(version=2,focus=lambda *a,**kw:result))
        handler.respond=lambda code,value:replies.append((code,value))
        handler.path='/activate';body=json.dumps({'version':1,'url':'https://example.test/team/issues','entryId':'workspace'}).encode()
        handler.headers={'Content-Length':str(len(body)),'X-Chrome-Profile':'Default'};handler.rfile=io.BytesIO(body)
        with patch('host.log_record') as log:
            handler.do_POST();self.assertEqual(replies[-1],(422,result));self.assertTrue(log.call_args[0][0]['entryRequest'])
        handler.headers={'Content-Length':'0'};handler.rfile=io.BytesIO()
        with patch('host.log_record'):handler.do_POST()
        self.assertEqual(replies[-1][0],409)


    def test_index_is_profile_scoped_and_cleared_on_disconnect(self):
        session=Session(io.BytesIO());session.ready=True
        session.receive({'type':'search_index','index':{'profile':'Work','items':[]}})
        self.assertIsNone(session.index)
        session.receive({'type':'search_index','index':{'profile':'Default','items':[]}})
        self.assertEqual(session.index['kind'],'index')
        session.disconnect();self.assertIsNone(session.index)

    def test_group_status_is_read_only_and_organizing_requires_a_valid_window(self):
        handler=object.__new__(Handler);calls=[];replies=[]
        def request(payload,**kw):
            calls.append((payload,kw));return {'kind':'groups_state','groups':[],'tabs':[]}
        handler.server=SimpleNamespace(session=SimpleNamespace(focus=request))
        handler.respond=lambda code,value:replies.append((code,value))
        handler.path='/groups';handler.do_GET()
        self.assertEqual(calls[0][1]['request_type'],'groups_state')
        self.assertEqual(replies[0][0],200)
        handler.path='/groups/organize';body=b'{"windowId":-1}'
        handler.headers={'Content-Length':str(len(body))};handler.rfile=io.BytesIO(body)
        handler.do_POST();self.assertEqual(replies[-1][0],400);self.assertEqual(len(calls),1)

    def test_created_ack_must_confirm_requested_url_and_an_id(self):
        for response,valid in [({'kind':'opened','requestedURL':'https://example.test/a','tabId':'10'},True),
                               ({'kind':'opened','requestedURL':'https://example.test/b','tabId':'10'},False),
                               ({'kind':'opened','requestedURL':'https://example.test/a'},False)]:
            session=Session(io.BytesIO());session.ready=True
            session.send=lambda obj:session.receive({'type':'result','id':obj['id'],'result':response})
            result=session.focus({'version':1,'url':'https://example.test/a'},request_type='activate')
            self.assertEqual(result['kind']=='opened',valid)


    def test_preview_notifications_are_profile_scoped_and_contain_no_browsing_data(self):
        session=Session(io.BytesIO());session.ready=True
        with patch('host.notify_switcher') as notify:
            session.receive({'type':'tabs_changed','profile':'Work'})
            notify.assert_not_called()
            session.receive({'type':'tabs_changed','profile':'Default'})
            notify.assert_called_once_with()

    def test_preview_snapshot_requires_matching_profile(self):
        handler=object.__new__(Handler);handler.path='/tabs/recent';replies=[];calls=[]
        handler.respond=lambda code,value:replies.append((code,value))
        def request(payload,**kw):calls.append(kw);return {'kind':'recent_tabs','tabs':[]}
        handler.server=SimpleNamespace(session=SimpleNamespace(focus=request))
        handler.headers={'X-Chrome-Profile':'Work'};handler.do_GET();self.assertEqual(replies[-1][0],409);self.assertEqual(calls,[])
        handler.headers={'X-Chrome-Profile':'Default'};handler.do_GET();self.assertEqual(replies[-1][0],200)
        self.assertEqual(calls[0]['request_type'],'recent_tabs')

    def test_preview_focus_requires_the_requested_id_and_never_uses_activate(self):
        for actual,expected in [('10','focused'),('99','failed')]:
            session=Session(io.BytesIO());session.ready=True;sent=[]
            def send(obj):
                sent.append(obj)
                session.receive({'type':'result','id':obj['id'],'result':{'kind':'focused','tabId':actual,'matchType':'preview'}})
            session.send=send
            self.assertEqual(session.focus({'version':1,'tabId':10},request_type='recent_focus')['kind'],expected)
            self.assertEqual(sent[0]['type'],'recent_focus')

    def test_chunked_search_index_assembles_atomically_and_replaces_stale_transfers(self):
        session=Session(io.BytesIO());session.ready=True
        session.receive({'type':'search_index','index':{'profile':'Default','items':[{'title':'old'}]}})
        session.receive({'type':'search_index_chunk','transferId':'t1','seq':0,'total':2,'meta':{'profile':'Default'},'items':[{'title':'a'}]})
        self.assertEqual(session.index['items'],[{'title':'old'}])
        session.receive({'type':'search_index_chunk','transferId':'t2','seq':0,'total':2,'meta':{'profile':'Default'},'items':[{'title':'b1'}]})
        session.receive({'type':'search_index_chunk','transferId':'t2','seq':1,'total':2,'items':[{'title':'b2'}]})
        self.assertEqual(session.index['items'],[{'title':'b1'},{'title':'b2'}])
        self.assertIsNotNone(session.index_wire)


if __name__=='__main__':unittest.main()
