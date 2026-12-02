export function withScopesSetting<T>(setting: string, read: () => T): T {
    const was = process.env['TAB_RECAP_SESSION_SCOPES'];
    process.env['TAB_RECAP_SESSION_SCOPES'] = setting;
    try {
        return read();
    } finally {
        if (was === undefined) {
            delete process.env['TAB_RECAP_SESSION_SCOPES'];
        } else {
            process.env['TAB_RECAP_SESSION_SCOPES'] = was;
        }
    }
}
