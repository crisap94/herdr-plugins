import { dirname, join, relative } from 'node:path';

const SPECIFIER = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])([^'"\n]+)\2/gu;
const SRC_IMPORT = /^#src\/(.+)$/u;
const KEPT_FILES: readonly RegExp[] = [/^dist\//u, /^package\.json$/u, /^README\.md$/u, /^LICENSE$/u];

export function rewriteSrcImports(text: string, file: string, srcRoot: string): string {
    return text.replace(SPECIFIER, (whole, lead: string, quote: string, specifier: string) => {
        const match = SRC_IMPORT.exec(specifier);
        if (match === null) {
            return whole;
        }
        const target = relative(dirname(file), join(srcRoot, match[1] as string)).split('\\').join('/');
        return `${lead}${quote}${target.startsWith('.') ? target : `./${target}`}${quote}`;
    });
}

export function declarationImports(text: string): string {
    return text.replace(SPECIFIER, (whole, lead: string, quote: string, specifier: string) =>
        specifier.startsWith('.') && specifier.endsWith('.ts') && !specifier.endsWith('.d.ts')
            ? `${lead}${quote}${specifier.slice(0, -3)}.js${quote}`
            : whole,
    );
}

export function leftovers(text: string): readonly string[] {
    const found: string[] = [];
    for (const match of text.matchAll(SPECIFIER)) {
        const specifier = match[3] as string;
        if (/^#(src|test)\//u.test(specifier) || /(^|\/)testkit(\/|$)/u.test(specifier)) {
            found.push(specifier);
        }
    }
    return found;
}

export function strays(files: readonly string[]): readonly string[] {
    return files.filter((file) => !KEPT_FILES.some((allowed) => allowed.test(file)));
}

export function buildConfig(hasTypes: boolean): Record<string, unknown> {
    return {
        extends: './tsconfig.json',
        compilerOptions: {
            noEmit: false,
            allowImportingTsExtensions: true,
            rewriteRelativeImportExtensions: true,
            declaration: true,
            declarationMap: false,
            sourceMap: false,
            rootDir: 'src',
            outDir: 'dist',
            types: ['node'],
        },
        include: hasTypes ? ['src', 'types/*.d.ts'] : ['src'],
    };
}
