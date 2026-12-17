const test=require('node:test');
const assert=require('node:assert/strict');
globalThis.self=globalThis;
const {SankeyChart}=require('../dist/sankeyPlus.js');
const {samplePath,minDistance}=require('./helpers/circular-path-geometry.cjs');

// Hand-written topology and arbitrary integer weights: a local return bundle
// must nest consistently at both ends, regardless of its members' thickness.
function fixture(width=900){
 const nodes=[['entry',0,0],['upper',1,0],['middle',1,1],['lower',1,2],['exit',2,0]]
  .map(([name,horizontalSort,verticalSort])=>({name,horizontalSort,verticalSort}));
 const links=[['entry','upper',80],['upper','middle',45],['middle','exit',30],
  ['lower','exit',35],['upper','lower',30],['middle','lower',15]]
  .map(([source,target,value])=>({source,target,value}));
 const chart=new SankeyChart({id:n=>n.name,align:'left',width,height:1000,padding:25,scale:.3,iterations:10,
  nodes:{data:nodes,width:15,padding:25,minPadding:30,virtualPadding:7,horizontalSort:true,verticalSort:true,setPositions:false},
  links:{data:links,circularGap:1,circularLinkPortionTopBottom:1,circularLinkPortionLeftRight:.1,useVirtualRoutes:true,
   baseRadius:5,verticalMargin:100,horizontalMargin:60,virtualLinkType:'bezier',sortIterations:12,postSortIterations:4},
  arrows:{enabled:false}});chart.process();return chart;
}
for(const width of [900,1800])test('same-column return bundles retain full-path clearance at width '+width,()=>{
 const chart=fixture(width),returns=chart.graph.links.filter(l=>l.circular&&!l.isVirtual);
 for(let i=0;i<returns.length;i++)for(let j=i+1;j<returns.length;j++){
  const a=returns[i],b=returns[j];
  // Incoming/outgoing strokes on opposite faces of the same node have butt
  // caps and are masked by the node. Centerline tube distance is not a valid
  // collision measure for those endpoint pairs; check shared-side bundles.
  if(a.source===b.target||a.target===b.source) continue;
  const actual=minDistance(samplePath(a.path,160),samplePath(b.path,160));
  const required=(a.width+b.width)/2;
  assert.ok(actual+.1>=required,`Local returns overlap: ${a.source.name}→${a.target.name} / ${b.source.name}→${b.target.name}; clearance=${actual-required}`);
 }
});

const {parsePath} = require('./helpers/circular-path-geometry.cjs');

// Three stacked nodes, each with a loop and two reciprocal neighbours.
// The middle-to-upper return used to turn twice in the gap between them.
for (const circularSourceOrdering of [false, true]) {
  test(`ascending returns wrap above the target without side hints (ordered=${circularSourceOrdering})`, () => {
    const nodes = ['in','a','b','c','out'].map((name,i) => ({
      name, horizontalSort:i===0 ? 0 : i===4 ? 2 : 1, verticalSort:i
    }));
    const links = [
      ['in','a',9], ['a','b',17], ['b','a',12], ['b','c',6], ['c','b',7],
      ['c','out',9], ['b','out',17], ['a','out',19], ['a','a',19],
      ['b','b',16], ['c','c',14], ['c','a',7], ['a','c',8]
    ].map(([source,target,value]) => ({source,target,value}));
    const chart = new SankeyChart({
      id:n=>n.name, width:900, height:600, scale:0.3,
      nodes:{data:nodes, horizontalSort:true, verticalSort:true, circularSourceOrdering},
      links:{data:links, circularGap:1, baseRadius:5}
    });
    chart.process();
    const ascending = chart.graph.links.filter(l => l.circular && !l.isVirtual &&
      l.source.column === l.target.column && l.source.y0 > l.target.y1);
    assert.equal(ascending.length,3);
    for (const link of ascending) {
      assert.equal(link._forceCircularLinkType,undefined);
      assert.equal(link.circularLinkType,'top');
      const path = parsePath(link.path);
      const shelves = path.filter(({cmd,nums:[x,y]},i) => cmd === 'L' &&
        Math.abs(path[i-1].nums.at(-1)-y)<1e-6 &&
        Math.min(x,path[i-1].nums.at(-2)) <= link.target.x0 &&
        Math.max(x,path[i-1].nums.at(-2)) >= link.source.x1);
      assert.ok(shelves.length);
      for (const {nums:[,y]} of shelves) {
        assert.ok(y+link.width/2 <= link.target.y0,
          `${link.source.name} → ${link.target.name} misses the upper corridor at ${y}`);
      }
    }
  });
}
