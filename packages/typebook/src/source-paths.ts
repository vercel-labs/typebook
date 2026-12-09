/**
 * Path rules for the project's files. The inventory adds its own restriction
 * on build output; generated declaration pages do not. Mapped package sources
 * have a separate admission path in `declaration-source.ts`.
 */

/**
 * Hidden tools and environment files stay out of project source pages.
 * Repository workflows and ignore rules are useful documentation sources.
 */
const publishedDotNames = new Set(['.github', '.gitignore'])

function publishedName(name: string): boolean {
  return name !== 'node_modules' && !name.startsWith('.env') && (!name.startsWith('.') || publishedDotNames.has(name))
}

/**
 * Whether `file` is a project-relative path as the reader names files: `/`
 * separated, with no empty, `.` or `..` segment, so never absolute, and no
 * backslash or NUL. Any other spelling is refused rather than resolved, so a
 * name is one file, and every check sees the name a read would use.
 */
export function isSourcePath(file: string): boolean {
  if (!file || /[\\\0]/.test(file)) return false
  return file.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..')
}

/**
 * Whether `file` can name a project source page. Generated declarations under
 * `dist` are allowed here; entering the inventory requires `isInventoryPath`.
 * Installed package-source URLs are checked separately by `isPackageSource`.
 */
export function isPublishablePath(file: string): boolean {
  return isSourcePath(file) && file.split('/').every(publishedName)
}

/** A project file that can enter the inventory: build output is never listed. */
export function isInventoryPath(file: string): boolean {
  return isPublishablePath(file) && !file.split('/').includes('dist')
}
