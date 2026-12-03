import { realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const packageDirectory = fileURLToPath(new URL('../', import.meta.url));

function toPath(source) {
  return source instanceof URL || source.startsWith('file:') ? fileURLToPath(source) : resolve(source);
}

function isOutside(relativePath) {
  return isAbsolute(relativePath) || relativePath === '..' || relativePath.startsWith(`..${sep}`);
}

export function bodyFileReference(source) {
  const path = toPath(source);
  const entry = relative(packageDirectory, path);
  if (isOutside(entry)) return pathToFileURL(path).href;
  return entry.split(sep).join('/');
}

export function createParameterFileReference(scripts) {
  const linkedDirectories = new Map();
  for (const { url } of scripts) {
    const scriptPath = fileURLToPath(url);
    if (isOutside(relative(packageDirectory, scriptPath))) continue;
    const mountedDirectory = dirname(scriptPath);
    const actualDirectory = dirname(realpathSync(scriptPath));
    // Module imports use real paths, but the manifest records where they are mounted.
    if (actualDirectory !== mountedDirectory && !linkedDirectories.has(actualDirectory)) {
      linkedDirectories.set(actualDirectory, mountedDirectory);
    }
  }
  const aliases = [...linkedDirectories].sort(([a], [b]) => b.length - a.length);
  return (source) => {
    const path = toPath(source);
    if (isOutside(relative(packageDirectory, path))) {
      for (const [actualDirectory, mountedDirectory] of aliases) {
        const entry = relative(actualDirectory, path);
        if (!isOutside(entry)) return bodyFileReference(resolve(mountedDirectory, entry));
      }
    }
    return bodyFileReference(path);
  };
}

export function bodyFileUrl(reference) {
  if (typeof reference !== 'string' || !reference) throw new Error('Invalid saved body file reference');
  if (reference.startsWith('file:')) return pathToFileURL(fileURLToPath(reference)).href;
  const path = resolve(packageDirectory, reference);
  if (bodyFileReference(path) !== reference) throw new Error(`Invalid saved body file reference: ${reference}`);
  return pathToFileURL(path).href;
}
