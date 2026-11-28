Bookmark Workspaces v0.3.0 makes bookmark-associated tabs recognizable and app-entry actions clearer.

- Add green tab icons with gold badges: filled stars for directly saved pages, outlined stars for associated bookmark views.
- Show the saved entry name with the current page title as context. Content-title queries can retain the page title with a named bookmark association.
- Avoid showing an ordinary tab and its app-entry alias twice for the same query. Preserve separate exact saved-page and historical-link actions.
- Show existing-tab counts on saved app entries and use a verified remembered/recent tab hint for Return. Preserve original copy and explicit new-tab URLs.
- Re-resolve stale favorite hints within their configured scope; continue blocking ambiguous or excluded targets instead of opening duplicates.
- Refresh entry hints on tab activation and window focus changes.

App-entry associations remain opt-in and profile scoped. Public defaults contain no personal entry rules. Bookmark names, saved URLs, history limits and shortcut bindings are unchanged.

macOS binaries are ad-hoc signed and are not Apple-notarized. Follow the README's source-build instructions if Gatekeeper blocks a downloaded executable.
