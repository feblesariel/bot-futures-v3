// A detail refresh replaces its snapshot; repeated identities within a payload
// are rendered once. Financial no-ops are rejected by the backend itself.
export function positionTimelineEvents(events = []) {
  return [...new Map(events.map(event => {
    const id = event.id || `${event.type}:${event.at}:${event.orderId || ''}:${event.reason || ''}:${event.data?.newStop ?? ''}`;
    return [id, { ...event, id }];
  })).values()];
}
