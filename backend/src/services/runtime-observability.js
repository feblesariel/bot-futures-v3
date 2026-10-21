const {monitorEventLoopDelay,performance}=require('node:perf_hooks');
function runtimeObservability({processRef=process,delay=monitorEventLoopDelay({resolution:20})}={}) {
  delay.enable();
  let previousCpu=processRef.cpuUsage(),previousAt=performance.now();
  return {
    snapshot(pool) {
      const memory=processRef.memoryUsage();
      const cpu=processRef.cpuUsage(),at=performance.now(),elapsed=at-previousAt;
      const oneCorePct=elapsed>0?((cpu.user-previousCpu.user)+(cpu.system-previousCpu.system))/1000/elapsed*100:null;
      previousCpu=cpu;previousAt=at;
      return {memory:{rss:memory.rss,heapUsed:memory.heapUsed,heapTotal:memory.heapTotal},
        cpuMicroseconds:cpu,cpu:{oneCorePct,sampleMs:elapsed},
        eventLoop:{p95Ms:delay.percentile(95)/1e6,p99Ms:delay.percentile(99)/1e6,maxMs:delay.max/1e6,scope:'PROCESS_LIFETIME'},
        databasePool:pool?{size:pool.size,available:pool.available,inUse:pool.using,waiting:pool.waiting}:null};
    },
    close(){delay.disable();},
  };
}
module.exports={runtimeObservability};
