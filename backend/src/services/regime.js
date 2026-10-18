// Single authority for new setups. Historical positions use their snapshots.
const {context:directionalContext,classify}=require('./scalping');
module.exports={classify,directionalContext};
