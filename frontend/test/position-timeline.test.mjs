import { test } from 'node:test';
import assert from 'node:assert/strict';
import { positionTimelineEvents } from '../src/position-timeline.mjs';

test('timeline replaces repeated identities within each refetch without mutating evidence',()=>{
  const be={id:'stop:2026-10-04T05:03:24Z:0.09049:BREAK_EVEN',type:'BREAK_EVEN_ACTIVATED',at:'2026-10-04T05:03:24Z',data:{newStop:.09049}};
  const payload=[be,{...be}],first=positionTimelineEvents(payload),refetched=positionTimelineEvents(payload);
  assert.equal(first.length,1); assert.deepEqual(refetched,first); assert.equal(payload.length,2);
  const trailing={...be,id:'stop:next',type:'STOP_MOVED',data:{newStop:.09050}};
  assert.equal(positionTimelineEvents([...payload,trailing]).length,2);
});

test('legacy events get a stable semantic key when ordering changes',()=>{
  const old={type:'POSITION_OPENED',at:'2026-10-04T05:03:24Z',orderId:7};
  assert.equal(positionTimelineEvents([old])[0].id,positionTimelineEvents([{id:'new'},old])[1].id);
  assert.deepEqual(positionTimelineEvents(),[]);
});
