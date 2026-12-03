const test=require('node:test'),assert=require('node:assert/strict');
const {rectangle,contains,intersects}=require('../renderer/selection.js');
test('反向框选与正向框选得到同一矩形；页面完整包围与节点相交规则一致',()=>{
  const a={x:20,y:30},b={x:180,y:120},box=rectangle(a,b);assert.deepEqual(box,rectangle(b,a));
  assert.equal(contains(box,{left:40,top:40,right:100,bottom:80,width:60,height:40}),true);
  const parent={left:0,top:0,right:500,bottom:500,width:500,height:500};assert.equal(contains(box,parent),false);
  const partial={left:160,top:50,right:250,bottom:100,width:90,height:50};assert.equal(contains(box,partial),false);assert.equal(intersects(box,partial),true);
  assert.equal(intersects(box,{left:180,top:30,right:180,bottom:80,width:0,height:50}),false);
});
