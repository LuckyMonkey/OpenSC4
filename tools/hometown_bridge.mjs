// SPDX-License-Identifier: AGPL-3.0-or-later
// Standalone importer for user-supplied Hometown geography. No upstream code vendored.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const TILE = 16;
const MAX_CELLS = 262144;
const AREA_PER = { residential: 50, commercial: 35, industrial: 100 };
const ROAD_KIND = { motorway: 'Maxis El Highway', trunk: 'Avenue', primary: 'Avenue',
  secondary: 'Road', tertiary: 'Road', residential: 'Street', living_street: 'Street',
  service: 'Street', unclassified: 'Road' };

function finite(n, name) {
  if (typeof n !== 'number' || !Number.isFinite(n)) throw new Error('Invalid ' + name);
  return n;
}

export function canonicalize(world, graph) {
  const w = finite(world.width, 'width'), h = finite(world.depth, 'depth');
  if (w <= 0 || h <= 0) throw new Error('Nonpositive map dimensions');
  // One padding cell on each side. Keep continuous graph positions rather
  // than merging every intersection that falls in the same 16m cell.
  const width = Math.ceil(w / TILE) + 2, height = Math.ceil(h / TILE) + 2;
  if (width > 1024 || height > 1024 || width * height > MAX_CELLS) throw new Error('Map too large for initial engine; use a smaller bake');
  const pos = (x, z) => {
    x = finite(x, 'x'); z = finite(z, 'z');
    if (Math.abs(x) > w/2 + 0.2 || Math.abs(z) > h/2 + 0.2)
      throw new Error('Geometry outside baked bounds');
    // Existing ruleset adds 0.5 to place objects at tile centers.
    return { x: (x + w/2) / TILE + 0.5, y: (z + h/2) / TILE + 0.5 };
  };
  const entities = world.buildings.map((b, i) => {
    const klass = Object.hasOwn(AREA_PER, b.kind) ? b.kind : b.kind === 'civic' ? 'civic' : 'other';
    const area = finite(b.a, 'building area'), levels = finite(b.lv, 'building levels');
    if (area < 0 || levels < 0) throw new Error('Negative building dimensions');
    const count = AREA_PER[klass] ? Math.floor(area * Math.max(1, levels) / AREA_PER[klass]) : 0;
    const demand = { residential: '0x1000', commercial: '0x3000', industrial: '0x4000' }[klass];
    return { id: 'b' + i, kind: 'building', position: pos(...b.c),
      attributes: { class: klass, capacity: demand ? { [demand]: count } : {},
        source_id: String(b.id ?? i), source_class: b.kind,
        capacity_status: 'estimated from floor area; not actual residents or jobs' } };
  });
  const nn = graph.baseNodeCount ?? graph.nodeCount, ne = graph.baseEdgeCount ?? graph.edgeCount;
  if (![nn, ne].every(v => Number.isSafeInteger(v) && v >= 0)) throw new Error('Invalid graph counts');
  const nodes = Array.from({ length: nn }, (_, i) => ({
    id: 'n' + i, position: pos(graph.nx[i], graph.nz[i]), kind: 'Road'
  }));
  const edges = [];
  let omittedClosed = 0, omittedDegenerate = 0, directionLost = 0;
  for (let i = 0; i < ne; i++) {
    const a = graph.ea[i], b = graph.eb[i];
    if (!Number.isInteger(a) || !Number.isInteger(b) || !nodes[a] || !nodes[b])
      throw new Error('Invalid road endpoint ' + i);
    if (graph.blockedPlayer?.[i] || graph.blockedFlood?.[i]) { omittedClosed++; continue; }
    if (a === b || (graph.nx[a] === graph.nx[b] && graph.nz[a] === graph.nz[b])) {
      omittedDegenerate++; continue;
    }
    const road = world.roads[graph.eroad[i]];
    if (!road) throw new Error('Missing source road ' + i);
    if (road.o) directionLost++;
    edges.push({ id: 'e' + i, from: 'n' + a, to: 'n' + b,
      kind: ROAD_KIND[road.c] ?? 'Road', source_road_index: graph.eroad[i] });
  }
  return { schema: 'opensc4.canonical-city.v1',
    dimensions: { width, height, tile_metres: TILE }, entities, networks: { road: { nodes, edges } },
    provenance: { source: 'user-provided Hometown bake', name: world.name, origin: world.origin,
      capacity: 'candidate area assumptions, square metres per capacity unit', area_per: AREA_PER,
      unknown_buildings: 'unclassified; no invented capacity', pollution_upkeep: 'missing; not measured',
      omitted_closed: omittedClosed, omitted_degenerate: omittedDegenerate,
      direction_lost_edges: directionLost, road_limits: 'one-way, grade separation and original capacity not guaranteed' } };
}

export function requests(city, days) {
  if (!Number.isSafeInteger(days) || days < 1 || days > 30) throw new Error('Days must be 1..30');
  const calls = [
    ['hello', {}],
    ['command', { type: 'city_init', city, seed: 1, funds: 50000 }],
    ['command', { type: 'city_advance', days }],
    ['command', { type: 'city_layer', name: 'AirPollution' }],
    ['command', { type: 'city_traffic' }],
    ['shutdown', {}]
  ];
  return calls.map(([operation, payload], i) => ({
    protocol: 'opensc4.adapter.v1', request_id: i+1, operation, payload
  }));
}

export function decode(stdout, expected) {
  const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
  if (lines.length !== expected.length) throw new Error('Incomplete or unexpected sidecar response count');
  return lines.map((line, i) => {
    const r = JSON.parse(line);
    if (r.protocol !== expected[i].protocol || r.request_id !== expected[i].request_id || r.ok !== true)
      throw new Error('Sidecar failure at request ' + (i+1) + ': ' + JSON.stringify(r.error ?? r));
    if (expected[i].operation === 'command' && r.result?.accepted !== true)
      throw new Error('Command not accepted: ' + expected[i].payload.type);
    return r.result;
  });
}

export function verifyReport(city, days, hello, init, advance, pollution, traffic) {
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  check(hello?.backend_id === 'openglassbox-sidecar-v1', 'Unexpected backend');
  check(hello.capabilities?.external_commit?.startsWith('fd7d918'), 'Unpinned engine revision');
  check(init.city?.buildings === city.entities.length, 'Building count mismatch');
  check(Number.isInteger(init.city?.anchored_buildings) && init.city.anchored_buildings <= city.entities.length && init.city.anchored_buildings >= 0, 'Invalid anchored count');
  check(advance.stats?.tick - init.city.tick === days * 1440, 'Simulation clock did not advance as expected');
  const l = pollution.layer, t = traffic.traffic;
  check(l?.w === city.dimensions.width && l?.h === city.dimensions.height &&
    l.data?.length === l.w * l.h, 'Invalid pollution grid');
  check(l.data.every(v => Number.isSafeInteger(v) && v >= 0) &&
    l.data.reduce((a,b) => a+b,0) === l.total, 'Invalid pollution total');
  check(t?.segments?.length === city.networks.road.edges.length &&
    t.segments.every(row => row.length === 6 && row.every(Number.isFinite)), 'Invalid traffic segment count or values');
  check(Number.isFinite(advance.funds) && advance.months?.length === Math.floor(days/30), 'Invalid budget result');
  return { status:'passed', ticks:days*1440, buildings:init.city.buildings,
    anchored_buildings:init.city.anchored_buildings, road_segments:t.segments.length };
}

export function run(city, days) {
  const calls = requests(city, days);
  const sidecar = fileURLToPath(new URL('../sc4-lab/adapters/openglassbox/openglassbox_sidecar.py', import.meta.url));
  const child = spawnSync('python3', [sidecar], {
    input: calls.map(r => JSON.stringify(r)).join('\n') + '\n', encoding: 'utf8',
    timeout: 600000, maxBuffer: 64 * 1024 * 1024
  });
  if (child.error) throw child.error;
  if (child.status !== 0) throw new Error('Sidecar exit ' + child.status + ': ' + child.stderr);
  const [hello, init, advance, pollution, traffic] = decode(child.stdout, calls);
  return { schema: 'hometown-openglassbox.report.v1', provenance: city.provenance,
    dimensions: city.dimensions, hello, init, advance, pollution, traffic,
    verification: verifyReport(city, days, hello, init, advance, pollution, traffic),
    caveats: ['No SC4 assets loaded', 'Taxable bases and capacities are estimates',
      'Pollution sources and upkeep are missing, not observed zero',
      'No full-city save/load or interactive editing in this milestone'] };
}

function selfTest() {
  const world = { name: 'synthetic', width: 160, depth: 160,
    buildings: [{ id:'w1', kind:'residential', a:100, lv:2, c:[0,0] },
      { id:'w2', kind:'other', a:100, lv:1, c:[5,5] }],
    roads:[{ c:'residential', o:1 }] };
  const graph = { nodeCount:3, edgeCount:2, nx:[-10,0,10], nz:[0,0,0],
    ea:[0,1], eb:[1,2], eroad:[0,0], blockedPlayer:[0,1] };
  const city = canonicalize(world, graph);
  assert.deepEqual(city.dimensions, { width:12, height:12, tile_metres:16 });
  assert.equal(city.entities[0].attributes.capacity['0x1000'], 4);
  assert.deepEqual(city.entities[1].attributes.capacity, {});
  assert.equal(city.networks.road.edges.length, 1);
  assert.equal(city.provenance.direction_lost_edges, 1);
  assert.equal(city.provenance.omitted_closed, 1);
  assert.deepEqual(city, canonicalize(world, graph));
  assert.throws(() => canonicalize({...world, width:1000000}, graph), /too large/);
  assert.throws(() => canonicalize(world, {...graph, ea:[99,1]}), /endpoint/);
  const calls = requests(city, 1);
  assert.throws(() => requests(city, 0), /Days/);
  const fake = calls.map(r => JSON.stringify({ protocol:r.protocol, request_id:r.request_id,
    ok:true, result:{accepted:true} })).join('\n');
  assert.equal(decode(fake, calls).length, 6);
  assert.throws(() => decode(fake.split('\n').slice(1).join('\n'), calls), /count/);
  assert.throws(() => decode(fake.replace('"request_id":1','"request_id":99'), calls), /failure/);
  assert.throws(() => canonicalize({...world, width:17000, depth:16}, graph), /too large/);
  const hello = {backend_id:'openglassbox-sidecar-v1', capabilities:{external_commit:'fd7d918-test'}};
  const init = {city:{buildings:2, anchored_buildings:2, tick:0}};
  const advance = {stats:{tick:1440}, funds:50000, months:[]};
  const pollution = {layer:{w:12,h:12,data:Array(144).fill(0),total:0}};
  const traffic = {traffic:{segments:[[1,1,2,2,0,0]]}};
  assert.equal(verifyReport(city,1,hello,init,advance,pollution,traffic).status,'passed');
  assert.throws(() => verifyReport(city,1,hello,init,{...advance,stats:{tick:0}},pollution,traffic), /clock/);
  console.log('Importer and protocol self-test passed (synthetic fixture; native engine not exercised)');
}

async function main() {
  const [root, bake, daysArg = '1', ...flags] = process.argv.slice(2);
  if (root === '--self-test') return selfTest();
  if (!root || !bake || flags.some(f => f !== '--export-only'))
    throw new Error('Usage: node tools/hometown_bridge.mjs /path/to/hometown /path/to/bake.json [days] [--export-only]');
  const { World } = await import(pathToFileURL(resolve(root, 'world.js')).href);
  const { RoadGraph } = await import(pathToFileURL(resolve(root, 'graph.js')).href);
  const world = new World(JSON.parse(await readFile(bake, 'utf8')));
  const city = canonicalize(world, new RoadGraph(world));
  const days = Number(daysArg);
  const report = flags.includes('--export-only') ? city : run(city, days);
  console.log(JSON.stringify(report, null, 2));
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main().catch(e => { console.error(e.message); process.exitCode = 1; });
