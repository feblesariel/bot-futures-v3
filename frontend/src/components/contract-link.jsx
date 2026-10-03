import React from 'react';
import {buildBinanceFuturesUrl} from '../format';
export default function ContractLink({symbol}) {return <a className="contract-link table-primary" href={buildBinanceFuturesUrl(symbol)} target="_blank" rel="noopener noreferrer" onClick={event=>event.stopPropagation()}>{symbol}<span aria-hidden="true"> ↗</span></a>;}
