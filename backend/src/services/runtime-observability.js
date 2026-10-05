const {monitorEventLoopDelay}=require('node:perf_hooks');
function runtimeObservability({processRef=process,delay=monitorEventLoopDelay({resolution:20})}={}) {
  delay.enable();
  return {
    snapshot(pool) {
      const memory=processRef.memoryUsage();
      return {memory:{rss:memory.rss,heapUsed:memory.heapUsed,heapTotal:memory.heapTotal},
        cpuMicroseconds:processRef.cpuUsage(),
        eventLoop:{p95Ms:delay.percentile(95)/1e6,p99Ms:delay.percentile(99)/1e6,maxMs:delay.max/1e6,scope:'PROCESS_LIFETIME'},
        databasePool:pool?{size:pool.size,available:pool.available,inUse:pool.using,waiting:pool.waiting}:null};
    },
    close(){delay.disable();},
  };
}
module.exports={runtimeObservability};
