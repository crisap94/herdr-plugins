declare const Bun: {
    readonly TOML: { parse(text: string): unknown };
    readonly version: string;
    stringWidth(text: string): number;
    build(options: {
        readonly entrypoints: readonly string[];
        readonly compile: { readonly outfile: string };
        readonly bytecode: boolean;
        readonly format: 'esm';
        readonly minify: boolean;
        readonly external: readonly string[];
    }): Promise<{ readonly success: boolean; readonly logs: readonly { readonly message: string }[] }>;
    readonly Transpiler: new (options: { readonly loader: 'ts'; readonly trimUnusedImports: boolean }) => { transformSync(source: string): string };
};
