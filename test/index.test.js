const assert = require('node:assert/strict');
const test = require('node:test');

const {
  collectEnumAliases,
  collectExportAssignments,
  discoverBundleUrls,
  downloadAllBundles,
  getNumericEnumValue,
  parseBundleSources,
  renderProto,
  resolveReferencedModule,
} = require('../index');

test('waits for the discovered URL set to stabilize', async () => {
  const snapshots = [
    ['https://static.whatsapp.net/a.js'],
    ['https://static.whatsapp.net/a.js', 'https://static.whatsapp.net/b.js'],
    ['https://static.whatsapp.net/a.js', 'https://static.whatsapp.net/b.js'],
    ['https://static.whatsapp.net/a.js', 'https://static.whatsapp.net/b.js'],
  ];
  const page = {
    evaluate: async () => snapshots.shift() ?? snapshots.at(-1),
  };

  const urls = await discoverBundleUrls(page, 'ignored', {
    timeoutMs: 1000,
    pollIntervalMs: 0,
    sleep: async () => {},
  });

  assert.deepEqual(urls, [
    'https://static.whatsapp.net/a.js',
    'https://static.whatsapp.net/b.js',
  ]);
});

test('fails when any discovered bundle cannot be downloaded', async () => {
  const page = {
    evaluate: async (_callback, url) =>
      url.endsWith('/missing.js') ? null : 'const ok = true;',
  };

  await assert.rejects(
    downloadAllBundles(page, [
      'https://static.whatsapp.net/ok.js',
      'https://static.whatsapp.net/missing.js',
    ], {
      attempts: 1,
      sleep: async () => {},
    }),
    /missing\.js/
  );
});

test('extracts negative enum values represented by unary expressions', () => {
  const node = {
    type: 'UnaryExpression',
    operator: '-',
    argument: { type: 'Literal', value: 1 },
  };

  assert.equal(getNumericEnumValue(node), -1);
});

test('parses bundles independently to avoid declaration collisions', () => {
  const modules = parseBundleSources([
    'const duplicate = 1;',
    'const duplicate = 2;',
  ]);

  assert.equal(modules.length, 2);
});

test('renders a nested protobuf enum defined in a separate module', () => {
  const modules = parseBundleSources([
    `register('ParentSchema', function (exports) {
      parent.internalSpec = { label: [1, proto.TYPES.STRING] };
      exports.RecordSpec = parent;
    });`,
    `register('ChildSchema', function (exports) {
      var kind = { UNKNOWN: 0, FIRST: 1 };
      usage.internalSpec = { kind: [1, proto.TYPES.ENUM, kind] };
      exports.Record$Kind = kind;
      exports.UsageSpec = usage;
    });`,
  ]);
  const schema = renderProto(modules, 'fixture');

  assert.match(schema, /message Record \{[\s\S]*?enum Kind \{[\s\S]*?FIRST = 1;/);
  assert.equal((schema.match(/enum Kind \{/g) || []).length, 1);
  assert.match(schema, /Record\.Kind kind = 1;/);
});

test('extracts enum aliases without treating other call arguments as enum maps', () => {
  const [mod] = parseBundleSources([
    `register('Example', function () {
      var direct = { UNKNOWN: 0, RETRY: -1 };
      var fromFactory = makeEnum({ FIRST: 1, SECOND: 2 });
      var options = configure(direct, { enabled: true });
      configure({ timestamp: 1 });
    });`,
  ]);

  assert.deepEqual(collectEnumAliases(mod), {
    direct: [
      { name: 'UNKNOWN', id: 0 },
      { name: 'RETRY', id: -1 },
    ],
    fromFactory: [
      { name: 'FIRST', id: 1 },
      { name: 'SECOND', id: 2 },
    ],
  });
});

test('skips plain function exports while keeping schema and unresolved exports', () => {
  const [mod] = parseBundleSources([
    `register('Example', function (exports) {
      function utility() {}
      function message() {}
      function unknown() {}
      function reassigned() {}
      reassigned = other;
      message.internalSpec = {};
      exports.writeValue = utility, exports.MessageSpec = message;
      exports.OtherMessage = message;
      exports.UnknownSpec = unknown;
      exports.ExportedAlias = reassigned;
      exports.Unresolved = notDeclared;
    });`,
  ]);

  assert.deepEqual(
    collectExportAssignments(mod, {}).map((node) => node.property.name),
    ['MessageSpec', 'OtherMessage', 'UnknownSpec', 'ExportedAlias', 'Unresolved']
  );
});


test('resolves schema module references through inline calls and aliases', () => {
  const [inline, aliased] = parseBundleSources([
    'requireModule("ProfileSchema").Profile$Kind; schema.Profile$Kind;',
  ]).map(({ expression }) => expression);
  const aliases = [{ alias: 'schema', module: 'ProfileSchema' }];

  assert.equal(resolveReferencedModule(inline.object, aliases), 'ProfileSchema');
  assert.equal(resolveReferencedModule(aliased.object, aliases), 'ProfileSchema');
  assert.equal(resolveReferencedModule(aliased.object, []), undefined);
});
