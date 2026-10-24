// One sizing price authority; only the evidence/cost adapter differs by mode.
function projected(op,policy,mode){
 if(mode==='PAPER')return require('./paper-costs').projectedPaperFill(op,policy).entry;
 const price=Number(op.executionLiquidity?.expectedPrice);
 return price>0&&op.executionLiquidity?.accepted===true?price:Number(op.entryReference);
}
module.exports={projected};
