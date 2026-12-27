import { readdir, readFile, stat } from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../legacy-frontend');
const htmlAttributePattern = /\b(?:src|href)=["']([^"'#?][^"']*)["']/gi;
const cssUrlPattern = /url\(([^)]+)\)/gi;
const ignoredPrefixes = ['http://', 'https://', 'mailto:', 'tel:', 'data:', 'javascript:'];
const runtimeRoutes = new Set(['/ad.js', '/ads.js', '/delivery.js', '/ads-sdk.js']);
const ignoredHtmlDirectories = new Set(['backend', '.git', 'node_modules', '.next', 'dist']);
const filesToCheck = [];
const failures = [];

function normalizeAssetRef(raw) {
    const value = String(raw || '')
        .trim()
        .replace(/^["']|["']$/g, '');
    if (!value) return null;
    if (value.startsWith('#')) return null;
    if (ignoredPrefixes.some((prefix) => value.startsWith(prefix))) return null;
    if (value.startsWith('//')) return null;
    if (value.includes('{{') || value.includes('<%')) return null;
    const [withoutHash] = value.split('#');
    const [withoutQuery] = withoutHash.split('?');
    if (runtimeRoutes.has(withoutQuery)) return null;
    return withoutQuery.trim() || null;
}

async function walkHtmlFiles(directory) {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
        if (ignoredHtmlDirectories.has(entry.name)) continue;
        const absolutePath = path.join(directory, entry.name);
        if (entry.isDirectory()) {
            await walkHtmlFiles(absolutePath);
            continue;
        }
        if (entry.isFile() && entry.name.toLowerCase().endsWith('.html')) {
            filesToCheck.push(absolutePath);
        }
    }
}

async function addCssFiles() {
    const candidates = ['styles.css', 'home.css'];
    for (const candidate of candidates) {
        const absolutePath = path.join(rootDir, candidate);
        try {
            const info = await stat(absolutePath);
            if (info.isFile()) {
                filesToCheck.push(absolutePath);
            }
        } catch {
            failures.push(`Missing expected stylesheet: ${candidate}`);
        }
    }
}

function resolveRef(sourcePath, assetRef) {
    if (assetRef.startsWith('/')) {
        return path.join(rootDir, assetRef.slice(1));
    }
    return path.resolve(path.dirname(sourcePath), assetRef);
}

async function validateFile(sourcePath) {
    const content = await readFile(sourcePath, 'utf8');
    const matcher = sourcePath.toLowerCase().endsWith('.css') ? cssUrlPattern : htmlAttributePattern;
    let match;
    while ((match = matcher.exec(content)) !== null) {
        const rawRef = sourcePath.toLowerCase().endsWith('.css') ? match[1] : match[1];
        const assetRef = normalizeAssetRef(rawRef);
        if (!assetRef) continue;
        const resolvedPath = resolveRef(sourcePath, assetRef);
        try {
            const info = await stat(resolvedPath);
            if (!info.isFile()) {
                failures.push(`${path.relative(rootDir, sourcePath)} -> ${assetRef} is not a file`);
            }
        } catch {
            failures.push(`${path.relative(rootDir, sourcePath)} -> missing ${assetRef}`);
        }
    }
}

async function main() {
    await walkHtmlFiles(rootDir);
    await addCssFiles();

    for (const filePath of filesToCheck) {
        await validateFile(filePath);
    }

    if (failures.length > 0) {
        console.error('Static validation failed.');
        failures.slice(0, 200).forEach((failure) => console.error(`- ${failure}`));
        process.exit(1);
    }

    console.log(`Static validation passed for ${filesToCheck.length} files.`);
}

main().catch((error) => {
    console.error('Static validation crashed.');
    console.error(error instanceof Error ? error.stack || error.message : error);
    process.exit(1);
});
