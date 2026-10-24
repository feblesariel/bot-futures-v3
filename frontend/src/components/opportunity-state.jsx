import React from 'react';
import {opportunityOutcome} from '../opportunity-presentation.mjs';
export default function OpportunityState({opportunity}){
 const view=opportunityOutcome(opportunity);
 return <><span>{view.statusLabel}</span>{!view.active&&!view.executed&&<small className="opportunity-reason">{view.shortReason}</small>}</>;
}
