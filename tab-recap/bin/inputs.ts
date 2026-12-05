import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export const BINARY = join('dist', 'tab-recap');
export const STAMP = join('dist', 'tab-recap.stamp');

const FOLDERS = ['src', 'bin', 'skills'];
const FILES = ['package.json', 'herdr-plugin.toml', join('..', 'bun.lock')];
const PACKAGES = join('..', 'packages');
const SKIPPED = new Set(['node_modules']);

interface Walked {
    readonly files: readonly string[];
    readonly folders: readonly string[];
}

function walk(folder: string): Walked {
    if (!existsSync(folder)) {
        return { files: [], folders: [] };
    }
    const entries = readdirSync(folder, { withFileTypes: true })
        .filter((entry) => !SKIPPED.has(entry.name))
        .toSorted((left, right) => left.name.localeCompare(right.name));
    const below = entries.filter((entry) => entry.isDirectory()).map((entry) => walk(join(folder, entry.name)));
    return {
        files: entries.filter((entry) => !entry.isDirectory()).map((entry) => join(folder, entry.name)).concat(below.flatMap((one) => one.files)),
        folders: [folder].concat(below.flatMap((one) => one.folders)),
    };
}

function packagesOf(root: string): readonly string[] {
    return existsSync(join(root, PACKAGES)) ? readdirSync(join(root, PACKAGES)).toSorted() : [];
}

function sourcesOf(root: string): Walked {
    const walked = [
        ...FOLDERS.map((folder) => walk(join(root, folder))),
        ...packagesOf(root).map((name) => walk(join(root, PACKAGES, name, 'src'))),
    ];
    return { files: walked.flatMap((one) => one.files), folders: walked.flatMap((one) => one.folders) };
}

function loneFilesOf(root: string): readonly string[] {
    return FILES.map((file) => join(root, file)).concat(packagesOf(root).map((name) => join(root, PACKAGES, name, 'package.json'))).filter((file) => existsSync(file));
}

export const inputsOf = (root: string): readonly string[] => sourcesOf(root).files.concat(loneFilesOf(root));

export const watchedOf = (root: string): readonly string[] => {
    const sources = sourcesOf(root);
    return sources.files.concat(sources.folders, loneFilesOf(root));
};
