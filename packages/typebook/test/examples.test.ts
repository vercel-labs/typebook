import assert from 'node:assert/strict'
import test from 'node:test'
import { exampleProject } from '../src/examples.ts'

const packageRoot = '/repo'
const base = {
  configDirectory: '/repo/examples/app',
  copiedDirectory: '/repo/examples/app',
  packageRoot,
  packageJson: { name: '@acme/kit', exports: { '.': './dist/index.js', './session': { types: './dist/session.d.ts' } } },
  packageConfig: { compilerOptions: { rootDir: 'src', outDir: 'dist', paths: { '#internal/*': ['src/internal/*'] } } },
  packageSources: {},
  modules: ['/repo/node_modules'],
}

test('exports lead to the sources they are built from, beside the package aliases', () => {
  const project = exampleProject({ ...base, exampleConfig: { compilerOptions: { strict: true } } })
  assert.deepEqual(project.compilerOptions['paths'], {
    '@acme/kit': ['/repo/src/index.ts'],
    '@acme/kit/session': ['/repo/src/session.ts'],
    '#internal/*': ['/repo/src/internal/*'],
    '*': ['/repo/node_modules/*', '/repo/node_modules/@types/*'],
  })
  assert.equal(project.compilerOptions['strict'], true)
  assert.deepEqual(project.include, ['**/*'], "the authored default names the example's copies")
})

test('relative paths keep naming the copies inside the example, and the authored files elsewhere', () => {
  const project = exampleProject({
    ...base,
    exampleConfig: {
      extends: ['../tsconfig.base.json', '@acme/tsconfig'],
      compilerOptions: { rootDir: '.', typeRoots: ['./types', '../../node_modules/@types'], paths: { '@shared/*': ['../shared/*'], '@kit': ['./local.ts'] } },
      files: ['main.ts', '../shared/setup.ts'],
      exclude: ['dist'],
      references: [{ path: '../shared' }],
    },
  })
  assert.deepEqual(project.extends, ['/repo/examples/tsconfig.base.json', '@acme/tsconfig'], 'a package name is left as written')
  assert.equal(project.compilerOptions['rootDir'], '.')
  assert.deepEqual(project.compilerOptions['typeRoots'], ['./types', '/repo/node_modules/@types'], 'authored type roots replace the default')
  const paths = project.compilerOptions['paths'] as Record<string, readonly string[]>
  assert.deepEqual(paths['@shared/*'], ['/repo/examples/shared/*'])
  assert.deepEqual(paths['@kit'], ['./local.ts'], 'an authored alias wins over the mapping')
  assert.deepEqual(project.files, ['main.ts', '/repo/examples/shared/setup.ts'])
  assert.deepEqual(project.include, [], 'with files and no include, nothing else is included')
  assert.deepEqual(project.exclude, ['dist'])
  assert.deepEqual(project.references, [{ path: '/repo/examples/shared' }])
})

test('without copies, every relative path names the authored place', () => {
  const { copiedDirectory: _, ...uncopied } = base
  const project = exampleProject({ ...uncopied, configDirectory: packageRoot, exampleConfig: { compilerOptions: { baseUrl: '.' }, include: ['/overlay/*.ts'] } })
  assert.equal(project.compilerOptions['baseUrl'], '/repo')
  assert.deepEqual(project.include, ['/overlay/*.ts'])
})

test("where the overlay's place reaches the installed packages, they are not named, so each package's exports decide", () => {
  const project = exampleProject({ ...base, modules: [], exampleConfig: { compilerOptions: { strict: true } } })
  const paths = project.compilerOptions['paths'] as Record<string, readonly string[]>
  assert.equal(paths['*'], undefined, 'no wildcard bypasses exports')
  assert.deepEqual(paths['@acme/kit'], ['/repo/src/index.ts'], "the package's exports still lead to its sources")
  assert.equal('typeRoots' in project.compilerOptions, false, "type packages are found from the example's place")
  const authored = exampleProject({ ...base, modules: [], exampleConfig: { compilerOptions: { typeRoots: ['./types'] } } })
  assert.deepEqual(authored.compilerOptions['typeRoots'], ['./types'], 'authored type roots are kept')
})
