// SPDX-License-Identifier: AGPL-3.0-or-later
// Invented test city; does not require Hometown or any Maxis assets.
import assert from 'node:assert/strict';
import { canonicalize, run } from './hometown_bridge.mjs';
const world = {
  name:'native-smoke-fixture', width:320, depth:320,
  buildings:[
    {id:'home',kind:'residential',a:5000,lv:2,c:[-48,16]},
    {id:'work',kind:'commercial',a:3500,lv:2,c:[48,16]},
  ],
  roads:[{c:'residential',o:0}]
};
const graph = {nodeCount:3,edgeCount:2,nx:[-48,0,48],nz:[0,0,0],
  ea:[0,1],eb:[1,2],eroad:[0,0]};
const city = canonicalize(world,graph);
// Invented pollution input only for testing diffusion; not a real-world estimate.
city.entities[1].attributes.pollution = {air:20};
city.entities[1].attributes.pollution_radius = {air:2};
city.provenance.source = 'invented native smoke fixture';
const first = run(city,1), second = run(city,1);
assert.equal(first.verification.status,'passed');
assert.equal(first.verification.anchored_buildings,2);
assert.ok(first.pollution.layer.total > 0,'Synthetic pollution source must emit');
assert.deepEqual(first.advance,second.advance);
assert.deepEqual(first.pollution,second.pollution);
assert.deepEqual(first.traffic,second.traffic);
const monthly = run(city,30);
assert.equal(monthly.advance.months.length,1);
assert.equal(monthly.advance.months[0].tax_income,300);
assert.equal(monthly.advance.funds,50300);
console.log(JSON.stringify({fixture:'invented',oneDay:first.verification,
  pollution:first.pollution.layer.total,repeatedRun:'identical reported outputs',
  month:monthly.advance.months[0],backend:first.hello.backend_fingerprint},null,2));
