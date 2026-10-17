const fs=require('node:fs');
// One lease holder writes the normal log. No open file handles survive an
// append, so Windows can rename it. Archives are never overwritten or deleted.
function rotatingAppend(filename,{maxBytes=25*1024*1024,io=fs,now=Date.now,pid=process.pid}={}){
  let sequence=0;
  const status={rotations:0,lastArchive:null};
  function append(chunk,options){
    append.rotationError=null;
    if(io.statSync&&io.renameSync&&io.existsSync){
      let size=0;try{size=io.statSync(filename).size;}catch(error){if(error.code!=='ENOENT')throw error;}
      if(size>0&&size+Buffer.byteLength(chunk)>maxBytes){
        let archive;do{archive=`${filename}.${now()}.${pid}.${++sequence}`;}while(io.existsSync(archive));
        try{io.renameSync(filename,archive);status.rotations++;status.lastArchive=archive;}
        catch(error){
          // Another process may have rotated first, or Windows can deny rename
          // temporarily. Preserve the new evidence through the original append;
          // the caller reports rotation failure and the next write retries.
          append.rotationError=error;
        }
      }
    }
    io.appendFileSync(filename,chunk,options);
  }
  append.status=status;
  return append;
}
module.exports={rotatingAppend};
