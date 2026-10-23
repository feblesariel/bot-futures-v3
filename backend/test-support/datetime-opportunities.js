// Isolated persistence adapter: JSON retains milliseconds, DATE fields mimic
// the productive MySQL DATETIME(0) schema. No real database is loaded or used.
const {row}=require('../test/helpers');
const dates=['detectedAt','validUntil','finalizedAt','createdAt','updatedAt'];
function encoded(values){
 const copy=JSON.parse(JSON.stringify(values));
 for(const key of dates)if(copy[key]!=null)copy[key]=new Date(Math.floor(new Date(copy[key]).getTime()/1000)*1000);
 return copy;
}
function datetimeOpportunities(){
 const rows=[];
 const matches=(r,where={})=>Object.entries(where).every(([key,value])=>Array.isArray(value)?value.includes(r[key]):r[key]===value);
 const wrap=stored=>stored&&Object.assign(row(encoded(stored)),{
  async reload(){Object.assign(this,encoded(stored));return this;},
  async update(values){Object.assign(stored,encoded(values));await this.reload();return this;},
 });
 const model={
  async findByPk(id){await new Promise(resolve=>setImmediate(resolve));return wrap(rows.find(r=>r.id===Number(id)));},
  async findAll({where={}}={}){return rows.filter(r=>matches(r,where)).map(wrap);},
  async max(_field,{where={}}={}){const ids=rows.filter(r=>matches(r,where)).map(r=>r.id);return ids.length?Math.max(...ids):null;},
  async findOrCreate({where,defaults}){const existing=rows.find(r=>matches(r,where));if(existing)return [wrap(existing),false];
   const stored=encoded({id:rows.length+1,createdAt:new Date(),updatedAt:new Date(),...defaults,...where});rows.push(stored);return [wrap(stored),true];},
 };
 return {model,rows};
}
module.exports={datetimeOpportunities};
