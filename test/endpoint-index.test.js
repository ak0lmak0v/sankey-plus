const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../src/sortGraph.js'), 'utf8');
const helper = import('data:text/javascript;base64,' + Buffer.from(
  source.replace(/^import .*$/gm, '') + '\nfunction getNodeID(node, id) { return id(node); }'
).toString('base64'));

for (const endpoint of ['source', 'target']) {
  const port = endpoint === 'source' ? 'y0' : 'y1';
  const sort = endpoint === 'source' ? 'sortSourceLinks' : 'sortTargetLinks';
  test(endpoint + ' lookup is linear and rebuilt after endpoint changes', async () => {
    const nodes = Array.from({length: 32}, (_,key) => ({key, y0: key*10, y1: key*10+8}));
    const links = nodes.map(n => ({[endpoint]: {key: n.key}, width: 2}));
    let calls = 0;
    const run = (await helper)[sort];
    run({nodes,links}, n => { calls++; return n.key; });
    assert.ok(calls <= nodes.length + links.length);
    assert.deepEqual(links.map(l => l[port]), nodes.map(n => n.y0+1));
    links[0][endpoint].key = '1';
    links[1][endpoint].key = 0;
    run({nodes,links}, n => n.key);
    assert.equal(links[0][port], 11);
    assert.equal(links[1][port], 1);
  });
}
