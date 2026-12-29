import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate } from '../packages/rules';
import type { Observation, ObservationMap } from '../packages/contracts';
function row(probeId:string,value:unknown,options:Partial<Observation>={}):Observation {
  return {id:`s:${probeId}`,probeId,value,scope:'client_local',status:'ok',source:probeId,observedAt:'2026-11-05T00:00:00Z',durationMs:0,snapshotId:'s',semantics:'reported',sensitivity:'ordinary',...options};
}
test('rule invariants hold across incomplete, stale and independently sampled environments', () => {
  const valid:ObservationMap = {platform:row('platform','Linux'),worker:row('worker',{platform:'Win32'})};
  for(const status of ['unsupported','unavailable','not_allowed','timeout','error','cancelled','skipped'] as const) {
    for(const key of Object.keys(valid)) {
      const out=evaluate({...valid,[key]:{...valid[key],status}});
      assert.ok(!out.some((x)=>x.assessment==='mismatch'),`${key}/${status}`);
      assert.ok(!out.some((x)=>x.id==='noConflict'),`${key}/${status}`);
    }
  }
  for(const changed of [{snapshotId:'later'},{observedAt:'2026-11-05T00:00:06Z'},{reasonCode:'omitted_on_restore'},{value:undefined}])
    assert.ok(!evaluate({...valid,worker:{...valid.worker,...changed}}).some((x)=>x.assessment==='mismatch'));
  const cases: ObservationMap[] = [{},valid,{canvas:row('canvas',{first:'a',second:'a'})}];
  for(const input of cases) {
    const ids=new Set(Object.values(input).map((x)=>x.id));
    const result=evaluate(input);
    assert.equal(result.length,new Set(result.map((x)=>x.id)).size);
    assert.ok(result.every((x)=>x.evidenceIds.every((id)=>ids.has(id))));
  }
});
test('network comparison rejects unknown timezones, stale data and equal-offset aliases', () => {
  const local=row('timezone','Asia/Shanghai');
  for(const zone of ['not-a-zone','Asia/Singapore','Etc/GMT-8']) {
    const network=row('network',{ip:'8.8.8.8',geo:{status:'ok',timezone:zone}},{snapshotId:'n',scope:'network_observation'});
    assert.ok(!evaluate({timezone:local,network}).some((x)=>x.id==='networkTimezone'));
  }
  const network=row('network',{ip:'8.8.8.8',geo:{status:'ok',timezone:'America/New_York'}},{snapshotId:'n',scope:'network_observation'});
  const finding=evaluate({timezone:local,network}).find((x)=>x.id==='networkTimezone');
  assert.equal(finding?.assessment,'unusual');assert.equal(finding?.strength,'weak');
  assert.ok(!evaluate({timezone:local,network:{...network,observedAt:'2026-11-05T00:31:00Z'}}).some((x)=>x.id==='networkTimezone'));
});
