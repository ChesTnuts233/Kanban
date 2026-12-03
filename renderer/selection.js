(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.StudioSelection=api;})(globalThis,function(){
  'use strict';
  function rectangle(a,b){return {left:Math.min(a.x,b.x),top:Math.min(a.y,b.y),right:Math.max(a.x,b.x),bottom:Math.max(a.y,b.y)};}
  function contains(box,item){return item.width>0&&item.height>0&&item.left>=box.left&&item.right<=box.right&&item.top>=box.top&&item.bottom<=box.bottom;}
  function intersects(box,item){return item.width>0&&item.height>0&&item.right>box.left&&item.left<box.right&&item.bottom>box.top&&item.top<box.bottom;}
  function install(options){
    const {surface}=options,doc=surface.ownerDocument,win=doc.defaultView;
    const events=options.events||surface;
    let gesture=null,box=null,space=false;
    const active=()=>!options.active||options.active();
    function clean(){box?.remove();box=null;const previous=gesture;gesture=null;surface.classList.remove('is-panning');if(previous?.capture.hasPointerCapture?.(previous.id))previous.capture.releasePointerCapture(previous.id);return Boolean(previous);}
    function move(event){
      if(!gesture||event.pointerId!==gesture.id)return;
      event.preventDefault();event.stopImmediatePropagation();
      const dx=event.clientX-gesture.x,dy=event.clientY-gesture.y;
      if(!gesture.moved&&Math.hypot(dx,dy)<5)return;gesture.moved=true;
      if(gesture.pan){options.pan.move(dx,dy,gesture.origin);return;}
      const rect=rectangle(gesture,{x:event.clientX,y:event.clientY});
      if(!box){box=doc.createElement('div');box.className='studio-selection-box';box.setAttribute('aria-hidden','true');box.style.cssText='position:fixed;pointer-events:none;z-index:2147483647;border:1px solid #3974d5;background:rgba(57,116,213,.12);box-sizing:border-box;';doc.documentElement.append(box);}
      Object.assign(box.style,{left:rect.left+'px',top:rect.top+'px',width:(rect.right-rect.left)+'px',height:(rect.bottom-rect.top)+'px'});
    }
    function up(event){
      if(!gesture||event.pointerId!==gesture.id)return;
      const current=gesture;event.preventDefault();event.stopImmediatePropagation();clean();
      if(current.pan)return;
      if(current.moved){const rect=rectangle(current,{x:event.clientX,y:event.clientY});const hits=options.candidates().filter(candidate=>(options.hitTest||intersects)(rect,candidate.rect)).map(candidate=>candidate.item);options.select([...new Set([...(current.add?current.base:[]),...hits])]);}
      else options.click?.(current.event);
    }
    events.addEventListener('pointerdown',event=>{
      if(gesture||!active()||event.isPrimary===false)return;
      const pan=Boolean(options.pan&&(event.button===1||(space&&event.button===0)));
      if(!pan&&(event.button!==0||options.canStart&&!options.canStart(event)))return;
      event.preventDefault();event.stopImmediatePropagation();
      const capture=events===doc?doc.documentElement:surface;
      gesture={id:event.pointerId,capture,x:event.clientX,y:event.clientY,event,pan,moved:false,add:event.ctrlKey||event.metaKey||event.shiftKey,base:options.selected(),origin:pan?options.pan.start():null};
      if(pan)surface.classList.add('is-panning');capture.setPointerCapture?.(event.pointerId);
    },true);
    events.addEventListener('pointermove',move,true);events.addEventListener('pointerup',up,true);
    events.addEventListener('pointercancel',clean,true);events.addEventListener('lostpointercapture',()=>{if(gesture)clean();},true);
    // 阻止框选被浏览器文本选择和原生拖放接管。
    events.addEventListener('dragstart',event=>{if(gesture){event.preventDefault();event.stopImmediatePropagation();}},true);
    doc.addEventListener('keydown',event=>{
      if(!active()||event.target.closest?.('input,textarea,select,[contenteditable=true]'))return;
      if(event.code==='Space'&&options.pan){space=true;event.preventDefault();}
      if(event.key==='Escape'){if(gesture)clean();else options.escape?.();event.preventDefault();event.stopImmediatePropagation();}
    },true);
    doc.addEventListener('keyup',event=>{if(event.code==='Space')space=false;},true);
    win.addEventListener('blur',()=>{space=false;clean();});
    return {cancel:clean};
  }
  return {rectangle,contains,intersects,install};
});
