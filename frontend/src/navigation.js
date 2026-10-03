export const groups=[{label:'Trading Bot V3',pages:[
 {key:'center',label:'Centro de mando',path:'/',icon:'grid'},
 {key:'scanner',label:'Mercados',path:'/markets',icon:'market'},
 {key:'decisions',label:'Oportunidades',path:'/opportunities',icon:'routes'},
 {key:'portfolio',label:'Portafolio',path:'/portfolio',icon:'wallet'},
 {key:'settings',label:'Configuración',path:'/configuration',icon:'settings'},
 {key:'connections',label:'Conexiones',path:'/connections',icon:'exchange'},
]}];
export const pages=groups.flatMap(g=>g.pages);
export const pageFromPath=path=>pages.find(p=>p.path===(path.length>1?path.replace(/\/$/,''):path))?.key||'center';
export const pagePath=key=>pages.find(p=>p.key===key)?.path||'/';
