"use strict";
let context, master, voice, pauseTimer, playVersion = 0;
let queue = [], atIndex = 0, phase = "idle", offset = 0, startClock = 0, activeTrack = "";
let playRange = "clip";
const buffers = new Map();
let audioRequests=new Map(),audioAbort;

// A and B follow the selectors. Named tracks play the original audio at its own level.
function isPairStep(step){return step==="A" || step==="B";}
function trackFor(step){return isPairStep(step)?$("model"+step).value:step;}
function setQueue(steps,index){
  queue=steps;atIndex=index;
  if(steps[0]==="Noisy" && steps[1]==="A" && trackFor("A")==="Noisy"){
    queue=steps.slice(1);atIndex=Math.max(0,index-1);
  }
}

function bounds() {
  switch (playRange) {
    case "focus": return [sample.clip.focus.start, sample.clip.focus.end];
    case "full": return [0, 10];
    case "roi": return [roi.t0, roi.t1];
    default: return [sample.clip.start, sample.clip.end];
  }
}
function liveTime() {
  const [lo, hi] = bounds();
  return Math.min(hi, Math.max(lo, offset + (phase === "playing" ? context.currentTime - startClock : 0)));
}
function audioBytes(key) {
  const encoded=media[sample.id][key][0];
  if(Uint8Array.fromBase64) return Uint8Array.fromBase64(encoded);
  const raw = atob(encoded);
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}
function decodePCM(bytes) {
  const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const tag = i => String.fromCharCode(...bytes.subarray(i,i+4));
  let dataOffset = 0, length = 0;
  for (let i=12; i+8<=bytes.length;) {
    const size = view.getUint32(i+4,true);
    if (tag(i) === "data") {dataOffset=i+8;length=size/2;break;}
    i += 8 + size + (size % 2);
  }
  if (length !== 160000 || !dataOffset) throw Error(T("无效的音轨","Invalid audio track"));
  return new Int16Array(bytes.buffer,bytes.byteOffset+dataOffset,length);
}
function getBuffer(key,pcm) {
  if (buffers.has(key)) return buffers.get(key);
  pcm=pcm || decodePCM(audioBytes(key));
  const b=context.createBuffer(1,pcm.length,16000), y=b.getChannelData(0);
  for(let i=0;i<pcm.length;i++) y[i]=pcm[i]/32768;
  buffers.set(key,b);
  return b;
}
function resetAudio(){
  if(audioAbort)audioAbort.abort();
  audioAbort=hosted?new AbortController():null;
  audioRequests=new Map();buffers.clear();
}
function fetchBuffer(key){
  if(buffers.has(key))return Promise.resolve(buffers.get(key));
  const requests=audioRequests,signal=audioAbort.signal;
  if(!requests.has(key)){
    const request=fetch(media[sample.id][key][0],{signal}).then(response=>{
      if(!response.ok)throw Error(nameOf(key)+" · HTTP "+response.status);
      return response.arrayBuffer();
    }).then(bytes=>{
      signal.throwIfAborted();
      return getBuffer(key,decodePCM(new Uint8Array(bytes)));
    }).finally(()=>requests.delete(key));
    requests.set(key,request);
  }
  return requests.get(key);
}
function playbackError(error,version){
  if(version!==playVersion)return;
  phase="error";updatePlayback();$("playStatus").textContent=T("播放失败","Playback failed")+" · "+error.message;
}
function pairGain(key) {
  const [a,b]=pair();
  if (!$("matched").checked || (key!==a && key!==b)) return 1;
  const rms=sample.active_rms;
  return Math.min(rms[a],rms[b]) / rms[key];
}
function cancelSound() {
  playVersion++;
  clearTimeout(pauseTimer);
  if (voice) {
    voice.src.onended=null;
    try { voice.src.stop(); } catch {}
    voice.src.disconnect();voice.level.disconnect();voice=null;
  }
}
function setIdle(reset=true) {
  const pos=sample ? liveTime() : 0;
  cancelSound();phase="idle";queue=[];activeTrack="";
  offset=sample ? (reset ? bounds()[0] : pos) : 0;
  if (sample) updatePlayback();
}
function playStep(pos, version) {
  if (version!==playVersion) return;
  const [lo,hi]=bounds(),step=queue[atIndex];activeTrack=trackFor(step);
  offset=Math.max(lo, Math.min(hi-.005, pos));
  if(hosted && !buffers.has(activeTrack)){
    phase="loading";updatePlayback();
    fetchBuffer(activeTrack).then(()=>playStep(pos,version),error=>playbackError(error,version));
    return;
  }
  const src=context.createBufferSource(),level=context.createGain(), dur=hi-offset;
  src.buffer=getBuffer(activeTrack);src.connect(level);level.connect(master);voice={src,level};
  const now=context.currentTime, fade=Math.min(.008,dur/3), g=isPairStep(step)?pairGain(activeTrack):1;
  startClock=now;
  level.gain.setValueAtTime(0,now);
  level.gain.linearRampToValueAtTime(g,now+fade);
  level.gain.setValueAtTime(g,now+dur-fade);
  level.gain.linearRampToValueAtTime(0,now+dur);
  phase="playing";
  src.onended=()=>{
    src.disconnect();level.disconnect();
    if(version!==playVersion) return;
    voice=null;
    if(atIndex+1<queue.length) atIndex++;
    else if($("loop").checked) atIndex=0;
    else {phase="finished";offset=hi;updatePlayback();return;}
    phase="gap";offset=lo;updatePlayback();
    pauseTimer=setTimeout(()=>playStep(lo,version),playRange==="focus"?180:350);
  };
  src.start(now,offset,dur);updatePlayback();
}
async function begin(order,fromHere=false,forcedTime=null,initialIndex=0) {
  const [lo,hi]=bounds();
  const resume=fromHere && (phase==="playing" || phase==="paused" || phase==="idle");
  const previous=resume ? liveTime() : lo;
  const pos=forcedTime===null ? (previous>=hi-.02 ? lo : previous) : forcedTime;
  cancelSound();const version=playVersion;
  setQueue(order,initialIndex);activeTrack=trackFor(queue[atIndex]);phase="loading";offset=pos;updatePlayback();
  try {
    if(!context){context=new AudioContext();master=context.createGain();master.connect(context.destination);}
    master.gain.value=Number($("volume").value);
    if(context.state!=="running") await context.resume();
    if(version!==playVersion)return;
    if(hosted)await Promise.all(queue.map(step=>fetchBuffer(trackFor(step))));
    if(version===playVersion) playStep(pos,version);
  } catch(e) {
    playbackError(e,version);
  }
}
function pauseOrResume() {
  if(phase==="paused"){begin(queue,false,offset,atIndex);return;}
  if(phase!=="playing" && phase!=="gap") return;
  const pos=liveTime();
  cancelSound();phase="paused";offset=pos;updatePlayback();
}
function drawTime() {
  const pos=liveTime(),[lo,hi]=bounds();
  $("seek").value=pos;
  $("position").textContent=(pos-lo).toFixed(2)+" / "+(hi-lo).toFixed(2)+" s";
  paintClock(pos);
}
function updatePlayback() {
  const [lo,hi]=bounds();
  $("scope").value=playRange;
  $("seek").min=lo;$("seek").max=hi;
  $("pause").textContent=phase==="paused"?T("继续","Resume"):T("暂停","Pause");
  $("pause").disabled=!["playing","paused","gap"].includes(phase);
  const states={idle:T("就绪","Ready"),playing:T("播放","Playing"),paused:T("已暂停","Paused"),finished:T("已播完","Finished"),
    gap:T("切换中","Switching"),loading:T("载入","Loading"),error:T("播放失败","Playback failed")};
  const identified=activeTrack && phase!=="idle";
  $("playStatus").textContent=states[phase]+(identified?" · "+nameOf(activeTrack):"");
  const [a,b]=pair();$("playA").textContent="▶ A · "+nameOf(a);$("playB").textContent="▶ B · "+nameOf(b);
  const gains=[a,b].map((k,i)=>(i===0?"A ":"B ")+(20*Math.log10(pairGain(k))).toFixed(1)+" dB").join(" / ");
  $("gainNote").textContent=T("播放中点 A 或 B 可原位切换。A/B 固定增益 ","Click A or B to switch at the same time. Fixed A/B gain ")+gains+
     T("。逐轨试听使用原电平。",". Track-level controls use the original levels.");
  updateTimeline();updateTrackState();drawTime();
}
function playRangeOn(mode,order) {
  playRange=mode;begin(order,false,bounds()[0]);
}
function chooseRange(mode) {
  if(mode===playRange)return;
  playRange=mode;
  if(mode==="focus")zoomFocus();
  if(["playing","loading","gap"].includes(phase))begin(queue,false,bounds()[0],atIndex);
  else setIdle();
}
function zoomFocus(){
  const f=sample.clip.focus;
  setRegion({t0:f.start,t1:f.end,f0:0,f1:8000},"focus",false);
}
function seekTo(pos,whole=false) {
  const [lo,hi]=bounds();
  if(whole && (pos<lo || pos>hi))playRange="full";
  const [start,end]=bounds(), value=Math.max(start,Math.min(end,pos));
  if(["playing","loading","gap"].includes(phase)){
    if(value>=end-.002){cancelSound();phase="finished";offset=end;updatePlayback();}
    else begin(queue,false,value,atIndex);
    return;
  }
  offset=value;if(phase==="finished")phase="idle";
  updatePlayback();
}
function bindAudio() {
  $("playA").onclick=()=>begin(["A"],true);
  $("playB").onclick=()=>begin(["B"],true);
  $("sequence").onclick=()=>{
    const order=$("order").value;
    begin(order==="ba"?["B","A"]:order==="nab"?["Noisy","A","B"]:["A","B"]);
  };
  $("clean").onclick=()=>begin(["Clean"],true);$("noisy").onclick=()=>begin(["Noisy"],true);
  $("pause").onclick=pauseOrResume;
  $("stop").onclick=()=>setIdle();
  $("scope").onchange=()=>chooseRange($("scope").value);
  $("playRecommended").onclick=()=>playRangeOn("clip",sample.clip.focus?["A","B"]:["B"]);
  $("playFocus").onclick=()=>{zoomFocus();playRangeOn("focus",["A","B"]);};
  $("dockA").onclick=$("playA").onclick;$("dockB").onclick=$("playB").onclick;$("dockPause").onclick=pauseOrResume;
  $("volume").oninput=()=>{if(master)master.gain.value=Number($("volume").value);};
  $("matched").onchange=()=>{
    if(phase==="playing" && isPairStep(queue[atIndex])){begin(queue,false,liveTime(),atIndex);}
    else updatePlayback();
  };
  $("seek").oninput=()=>seekTo(Number($("seek").value));
  $("fullSeek").oninput=()=>seekTo(Number($("fullSeek").value),true);
  $("listenRoi").onclick=()=>playRangeOn("roi",["A","B"]);
  let lastPaint=0;
  function tick(now){if(phase==="playing" && now-lastPaint>30){drawTime();lastPaint=now;}requestAnimationFrame(tick);}
  requestAnimationFrame(tick);
}


const tiles=new Map(), objectURLs=[];
let observer, frameId=0, dragState=null, pairOnly=true, roiType="clip", roi;
const fields=["t0","t1","f0","f1"];

function segmentString(r) {return timeSpan(r.t0,r.t1)+" · "+(r.f0/1000).toFixed(2)+"–"+(r.f1/1000).toFixed(2)+" kHz";}
function clipBox(){return {t0:sample.clip.start,t1:sample.clip.end,f0:0,f1:8000};}
function queuePlots(){if(!frameId)frameId=requestAnimationFrame(()=>{frameId=0;drawPlots();});}
function fitCanvas(c) {
  const rect=c.getBoundingClientRect(), dpr=Math.min(devicePixelRatio||1,2);
  if(rect.width<2 || rect.height<2)return null;
  const w=Math.round(rect.width*dpr),h=Math.round(rect.height*dpr);
  if(c.width!==w)c.width=w;if(c.height!==h)c.height=h;
  const ctx=c.getContext("2d");ctx.imageSmoothingEnabled=false;return [ctx,w,h];
}
function crop(ctx,img,r,x,y,w,h){
  const ix=(img.width-1)*r.t0/10,iy=(img.height-1)*(1-r.f1/8000);
  const sw=Math.min(img.width-ix,(img.width-1)*(r.t1-r.t0)/10+1);
  const sh=Math.min(img.height-iy,(img.height-1)*(r.f1-r.f0)/8000+1);
  ctx.drawImage(img,ix,iy,sw,sh,x,y,w,h);
}
function rectOverlay(ctx,r,w,h,color){
  const x=r.t0*w/10,y=(1-r.f1/8000)*h,bw=(r.t1-r.t0)*w/10,bh=(r.f1-r.f0)*h/8000;
  ctx.save();ctx.lineWidth=Math.max(2,w/350);ctx.strokeStyle="#122532";ctx.strokeRect(x,y,bw,bh);
  ctx.strokeStyle=color;ctx.setLineDash([8,4]);ctx.strokeRect(x,y,bw,bh);ctx.restore();
}
function drawListeningCue(ctx,left,top,width,height){
  const focus=sample.clip.focus;
  if(!focus || (roiType!=="clip" && roiType!=="focus"))return;
  const x=left+width*(focus.t0-roi.t0)/(roi.t1-roi.t0);
  const y=top+height*(roi.f1-focus.f1)/(roi.f1-roi.f0);
  const w=width*(focus.t1-focus.t0)/(roi.t1-roi.t0),h=height*(focus.f1-focus.f0)/(roi.f1-roi.f0);
  ctx.save();
  ctx.lineWidth=3;ctx.strokeStyle="#2a163c";ctx.strokeRect(x,y,w,h);
  ctx.lineWidth=1.5;ctx.strokeStyle="#e3b9ff";ctx.strokeRect(x,y,w,h);
  ctx.restore();
}
function drawPlots(){
  if(!roi)return;
  for(const tile of tiles.values()){
    if(tile.card.hidden || !tile.img.complete || tile.img.naturalWidth===0)continue;
    const f=fitCanvas(tile.full),z=fitCanvas(tile.zoom);
    if(!f || !z)continue;
    f[0].drawImage(tile.img,0,0,f[1],f[2]);
    const preview=dragState?.preview;
    if(preview || roiType!=="clip")rectOverlay(f[0],preview||roi,f[1],f[2],!preview && roiType==="background"?"#64ffc0":"#ffb14a");
    crop(z[0],tile.img,roi,0,0,z[1],z[2]);
    drawListeningCue(z[0],0,0,z[1],z[2]);
  }
}
function plotBlock(kind){
  const label=el("div","plot-name"),title=el("span"),units=el("span");label.append(title,units);
  const box=el("div","plot"),axisY=el("div","axis-y"),can=el("canvas",kind),axisX=el("div","axis-x");
  const surface=el("div","plot-surface"),cursor=el("i","clock-line");surface.append(can);
  let extent;
  if(kind==="full"){
    extent=el("div","extent");extent.append(el("span"));surface.append(extent);
    markRange(extent,sample.clip.start,sample.clip.end);
  }
  cursor.setAttribute("aria-hidden","true");surface.append(cursor);box.append(axisY,surface,axisX);
  return {label,title,units,box,axisY,can,axisX,cursor,extent};
}
function ticks(axis,values){axis.replaceChildren(...values.map(v=>{const span=el("span");span.textContent=v;return span;}));}
function localizeTile(m,t){
  t.title.textContent=nameOf(m);
  t.fullBlock.title.textContent=T("全句 · 频率 (kHz)","Full recording · Frequency (kHz)");
  t.fullBlock.units.textContent=T("推荐 ","Rec. ")+timeSpan(sample.clip.start,sample.clip.end);
  t.fullBlock.extent.firstChild.textContent=T("推荐 3 秒","Rec. 3 s");
  const zone={clip:T("推荐 3 秒","Recommended 3 s"),focus:T("听辨短段","Focused excerpt"),speech:T("语音细节","Speech detail"),background:T("背景残留","Background residue"),custom:T("自定义框选","Custom selection")};
  t.zoomBlock.title.textContent=T("放大 · ","Zoom · ")+zone[roiType];t.zoomBlock.units.textContent=segmentString(roi);
  ticks(t.fullBlock.axisY,["8","4","0"]);ticks(t.fullBlock.axisX,["0","2","4","6","8","10 s"]);
  ticks(t.zoomBlock.axisY,[(roi.f1/1000).toFixed(2),((roi.f1+roi.f0)/2000).toFixed(2),(roi.f0/1000).toFixed(2)]);
  ticks(t.zoomBlock.axisX,[roi.t0.toFixed(2),((roi.t0+roi.t1)/2).toFixed(2),roi.t1.toFixed(2)+" s"]);
  t.full.setAttribute("aria-label",nameOf(m)+T("全句语谱图，可拖动框选"," full spectrogram, drag to select"));
  t.zoom.setAttribute("aria-label",nameOf(m)+T("框选放大图"," zoomed spectrogram"));
  t.rec.textContent=T("▶ 推荐 3 秒","▶ Recommended 3 s");
  t.boxPlay.textContent=T("▶ 框选","▶ Selection");t.switchHere.textContent=T("同位置切换","Switch here");
  t.fullPlay.textContent=T("▶ 全句原电平","▶ Full, original level");
  t.download.textContent=T("下载 WAV","Save WAV");t.download.download=sample.id+"_"+m+"_"+(lang==="zh"?"原音频":"original")+".wav";
}
function updateTrackState(){
  const both=pair();
  for(const [m,t] of tiles){
    const state=m===activeTrack?phase:"idle", side=m===both[0]?"A":m===both[1]?"B":"";
    t.card.dataset.state=state;
    const stateLabel=state==="playing"?T("播放中","Playing"):state==="paused"?T("已暂停","Paused"):"";
    t.tag.textContent=[side,stateLabel].filter(Boolean).join(" · ");t.tag.hidden=!t.tag.textContent;
    t.pause.disabled=!["playing","paused"].includes(state);t.pause.textContent=state==="paused"?T("继续","Resume"):T("暂停","Pause");
  }
}
function refreshTiles(){
  $("viewAll").setAttribute("aria-pressed",String(!pairOnly));$("viewPair").setAttribute("aria-pressed",String(pairOnly));
  const both=pair(),order=[...both,...trackOrder.filter(m=>!both.includes(m))],grid=$("tracks");
  for(const [index,m] of order.entries()){
    const t=tiles.get(m);
    t.card.hidden=pairOnly&&!both.includes(m);
    if(hosted && !t.card.hidden && !t.img.hasAttribute("src"))t.img.src=media[sample.id][m][1];
    if(grid.children[index]!==t.card)grid.insertBefore(t.card,grid.children[index]||null);
    localizeTile(m,t);
  }
  updateTrackState();paintClock(liveTime());queuePlots();
}
function makeTracks(){
  if(observer)observer.disconnect();
  for(const url of objectURLs)URL.revokeObjectURL(url);
  objectURLs.length=0;tiles.clear();$("tracks").replaceChildren();resetAudio();
  observer=new ResizeObserver(queuePlots);
  for(const m of trackOrder){
    const card=el("article","track");card.dataset.track=m;
    const header=el("div","top"),title=el("h3"),tag=el("span","tag");
    header.append(title,tag);
    const fullBlock=plotBlock("full"),zoomBlock=plotBlock("zoom");
    const row=el("div","track-actions"),download=el("a","download"),rec=el("button","track-recommended");
    const boxPlay=el("button"),switchHere=el("button"),fullPlay=el("button"),pause=el("button");
    if(hosted)download.href=media[sample.id][m][0];
    else{
      const url=URL.createObjectURL(new Blob([audioBytes(m)],{type:"audio/wav"}));
      objectURLs.push(url);download.href=url;
    }
    rec.onclick=()=>playRangeOn("clip",[m]);boxPlay.onclick=()=>playRangeOn("roi",[m]);
    fullPlay.onclick=()=>playRangeOn("full",[m]);switchHere.onclick=()=>begin([m],true);
    pause.onclick=pauseOrResume;
    row.append(rec,boxPlay,switchHere,pause,fullPlay,download);card.append(header,fullBlock.label,fullBlock.box,zoomBlock.label,zoomBlock.box,row);
    const img=new Image();img.onload=queuePlots;img.onerror=()=>{if(tiles.get(m)?.img===img)$("roiNote").textContent=T("语谱载入失败","Spectrogram load failed");};
    if(!hosted)img.src="data:image/png;base64,"+media[sample.id][m][1];
    const tile={card,title,tag,img,fullBlock,zoomBlock,full:fullBlock.can,zoom:zoomBlock.can,rec,boxPlay,switchHere,pause,fullPlay,download};
    tiles.set(m,tile);$("tracks").append(card);observer.observe(fullBlock.can);observer.observe(zoomBlock.can);
    bindDrag(fullBlock.can);
    zoomBlock.can.onclick=e=>{
      const bounds=zoomBlock.can.getBoundingClientRect(),relative=Math.min(1,Math.max(0,(e.clientX-bounds.left)/bounds.width));
      seekTo(roi.t0+relative*(roi.t1-roi.t0),true);
    };
  }
  refreshTiles();
}
function resetFields(){
  $("focusKey").hidden=!sample.clip.focus || (roiType!=="clip" && roiType!=="focus");
  for(const k of fields)$(k).value=(roi[k]/(k[0]==="f"?1000:1)).toFixed(2);
  for(const type of ["speech","background"])$(type).setAttribute("aria-pressed",String(roiType===type));
  $("zoomClip").setAttribute("aria-pressed",String(roiType==="clip"));
  const preset=sample.clip.roi[roiType];
  const description=roiType==="speech"?T("语音细节","Speech detail"):T("背景残留","Residual noise");
  const label=preset?description:roiType==="clip"?T("推荐段","Recommended excerpt"):roiType==="focus"?T("听辨短段","Focused excerpt"):T("自定义","Custom");
  $("roiNote").textContent=label+" · "+segmentString(roi)+T(" · 六轨同步框选，全频带试听。"," · Linked across tracks, full-band playback.");
}
function setRegion(r,type,selectForPlayback){
  const vals=fields.map(k=>r[k]);
  if(!vals.every(Number.isFinite)||r.t0<0||r.t1>10||r.t1-r.t0<.05||r.f0<0||r.f1>8000||r.f1-r.f0<30){
    $("roiNote").textContent=T("请输入 0–10 s 和 0–8 kHz 内的有效范围。","Enter a valid region within 0–10 s and 0–8 kHz.");return;
  }
  if(selectForPlayback || playRange==="roi")setIdle();
  roi={t0:r.t0,t1:r.t1,f0:r.f0,f1:r.f1};roiType=type;
  if(selectForPlayback)chooseRange("roi");
  if(playRange==="roi")offset=roi.t0;
  resetFields();refreshTiles();updatePlayback();
}
function mousePoint(e,c){
  const b=c.getBoundingClientRect(),unit=v=>Math.min(1,Math.max(0,v));
  return {t:10*unit((e.clientX-b.left)/b.width),f:8000*(1-unit((e.clientY-b.top)/b.height))};
}
function rectangle(p,q){return {t0:Math.min(p.t,q.t),t1:Math.max(p.t,q.t),f0:Math.min(p.f,q.f),f1:Math.max(p.f,q.f)};}
function bindDrag(c){
  c.onpointerdown=e=>{if(e.button!==0)return;dragState={c,p:mousePoint(e,c),x:e.clientX,y:e.clientY};c.setPointerCapture(e.pointerId);};
  c.onpointermove=e=>{
    if(!dragState||dragState.c!==c)return;
    const r=rectangle(dragState.p,mousePoint(e,c));
    if(r.t1-r.t0<.05 || r.f1-r.f0<30)return;
    dragState.preview=r;queuePlots();
  };
  c.onpointerup=e=>{
    if(!dragState||dragState.c!==c)return;
    const r=rectangle(dragState.p,mousePoint(e,c));
    const click=Math.hypot(e.clientX-dragState.x,e.clientY-dragState.y)<5;
    dragState=null;
    if(click){seekTo(mousePoint(e,c).t,true);queuePlots();}
    else if(r.t1-r.t0>=.05 && r.f1-r.f0>=30)setRegion(r,"custom",true);
    else queuePlots();
  };
  c.onpointercancel=()=>{dragState=null;queuePlots();};
}
async function exportFigure(){
  const recording=sample,models=pair();
  const images=models.map(m=>tiles.get(m).img);
  if(images.some(img=>!img.complete || !img.naturalWidth)){
    try{await Promise.all(images.map(img=>img.decode()));}
    catch{if(sample===recording)$("roiNote").textContent=T("语谱载入失败","Spectrogram load failed");return;}
    if(sample!==recording || pair().join()!==models.join())return;
  }
  const cv=el("canvas");cv.width=1440;cv.height=840;const x=cv.getContext("2d");
  x.fillStyle="white";x.fillRect(0,0,1440,840);x.fillStyle="#143d5a";x.font="bold 27px Segoe UI, Microsoft YaHei, sans-serif";
  x.fillText(T("样例 ","Recording ")+sample.id+" · "+groupLabel(sample.group)+" · "+sample.angle.toFixed(1)+"° · "+snr(sample.snr),30,40);
  x.font="18px Segoe UI, Microsoft YaHei, sans-serif";x.fillText(T("与 Clean 共用 −80…0 dB 色标，框选 ","Shared Clean reference, −80…0 dB. Selection ")+segmentString(roi),30,72);
  pair().forEach((m,i)=>{
    const t=tiles.get(m),left=28+i*711,width=635;
    x.fillStyle="#173950";x.font="bold 23px Segoe UI, Microsoft YaHei, sans-serif";x.fillText((i?"B · ":"A · ")+nameOf(m),left,118);
    x.font="16px Segoe UI, Microsoft YaHei, sans-serif";x.fillText(T("全句 · 频率 (kHz)","Full recording · Frequency (kHz)"),left,154);
    x.imageSmoothingEnabled=false;
    x.drawImage(t.img,left+40,170,width,235);x.save();x.translate(left+40,170);
    const recX=sample.clip.start*width/10,recWidth=(sample.clip.end-sample.clip.start)*width/10;
    x.strokeStyle="#62efd4";x.lineWidth=3;x.strokeRect(recX+1,2,recWidth-2,231);
    x.fillStyle="#b6f2de";x.fillRect(recX,0,recWidth,22);x.fillStyle="#064c40";x.font="14px Segoe UI, Microsoft YaHei, sans-serif";
    x.fillText(T("推荐 ","Rec. ")+timeSpan(sample.clip.start,sample.clip.end),recX+5,16);
    if(roiType!=="clip")rectOverlay(x,roi,width,235,roiType==="background"?"#64ffc0":"#ffb14a");x.restore();
    x.fillText("8",left,185);x.fillText("4",left,291);x.fillText("0",left,405);
    x.fillText("0 s",left+40,428);x.fillText("5 s",left+width/2+30,428);x.fillText("10 s",left+width+6,428);
    x.fillText(T("框选放大 · 频率 (kHz)","Selected region · Frequency (kHz)"),left,476);
    crop(x,t.img,roi,left+40,495,width,255);
    drawListeningCue(x,left+40,495,width,255);
    x.fillText((roi.f1/1000).toFixed(1),left,511);x.fillText((roi.f0/1000).toFixed(1),left,750);
    x.fillText(roi.t0.toFixed(2)+" s",left+40,778);x.fillText(roi.t1.toFixed(2)+" s",left+width-8,778);
  });
  cv.toBlob(blob=>{if(!blob)return;const a=el("a");const url=URL.createObjectURL(blob);a.href=url;
    a.download=sample.id+"_"+pair().join("_")+(lang==="zh"?"_语谱对照.png":"_spectrograms.png");a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);},"image/png");
}
function bindSpectra(){
  for(const [id,mode] of [["viewAll",false],["viewPair",true]])$(id).onclick=()=>{pairOnly=mode;refreshTiles();};
  for(const type of ["speech","background"])$(type).onclick=()=>setRegion(sample.clip.roi[type],type,false);
  $("zoomClip").onclick=()=>setRegion(clipBox(),"clip",false);
  $("apply").onclick=()=>setRegion(Object.fromEntries(fields.map(k=>[k,$(k).valueAsNumber*(k[0]==="f"?1000:1)])),"custom",true);
  $("export").onclick=exportFigure;
}


let waveformBounds=[];
function setWaveform(){
  let peaks=sample.waveform_peaks;
  if(!peaks){
    const pcm=decodePCM(audioBytes("Clean")),count=400,width=pcm.length/count;
    peaks=Array.from({length:count},(_,bin)=>{
      let lo=0,hi=0;
      for(let j=bin*width;j<(bin+1)*width;j++){lo=Math.min(lo,pcm[j]);hi=Math.max(hi,pcm[j]);}
      return [lo,hi];
    });
  }
  const peak=peaks.reduce((value,[lo,hi])=>Math.max(value,-lo,hi),1);
  waveformBounds=peaks.map(([lo,hi])=>[lo/peak,hi/peak]);
  drawWaveform();
}
function drawWaveform(){
  const c=$("wave"),size=c.getBoundingClientRect(), ratio=Math.min(devicePixelRatio||1,2);
  if(!size.width || !waveformBounds.length || !sample)return;
  c.width=Math.round(size.width*ratio);c.height=Math.round(size.height*ratio);
  const x=c.getContext("2d"),w=c.width,h=c.height,n=waveformBounds.length,mid=h*.54;
  x.fillStyle="#9badb6";x.fillRect(0,mid,w,1);
  waveformBounds.forEach(([lo,hi],i)=>{
    const time=(i+.5)*10/n;
    x.fillStyle=time>=sample.clip.start&&time<=sample.clip.end?"#09675b":"#5c7888";
    x.fillRect(i*w/n,mid-hi*h*.42,Math.max(1,w/n),Math.max(1,(hi-lo)*h*.42));
  });
}
function markRange(node,start,end){
  node.style.left=(10*start)+"%";node.style.width=(10*(end-start))+"%";
}
function scopeName(){
  if(playRange==="focus")return T("听辨短段","Focused excerpt");
  return playRange==="clip"?T("推荐 3 秒","Recommended 3 s"):playRange==="full"?T("全句","Full recording"):T("语谱框选","Spectrogram selection");
}
function updateTimeline(){
  const c=sample.clip,[lo,hi]=bounds();
  $("recommendedRange").textContent=timeSpan(c.start,c.end);
  const focus=c.focus;
  $("recommendedLabel").textContent=focus?T("▶ 推荐 3 秒 · A → B","▶ Recommended 3 s · A → B"):T("▶ 推荐 3 秒","▶ Recommended 3 s");
  $("playRecommended").title=focus?pair().map(nameOf).join(" → "):T("从推荐起点播放 B · ","Play track B from excerpt start · ")+nameOf(pair()[1]);
  $("focusRow").hidden=$("focusMark").hidden=$("focusOption").hidden=$("focusOption").disabled=!focus;
  if(focus){
    markRange($("focusMark"),focus.t0,focus.t1);
    const cues={speech:T("听这个音节有没有变轻或消失。","Listen for a syllable getting quieter or dropping out."),
      pause:focus.f1===1100?T("人声停下时，听中低频的背景声。","Listen for low-mid background sound in the pause."):T("人声停下时，听背景声是否还在。","Listen for background sound left in the pause."),
      extra:T("对照 Clean，留意人声背后的杂声。","Compare the sound behind the voice with Clean."),
      timbre:T("先听 Clean，再对照这几声的音色。","Listen to Clean, then compare the tone of the voice."),
      word:T("对照 Clean 里“"+(focus.word||"")+"”的发音。","Listen for “"+(focus.word||"")+"” in Clean and compare.")};
    $("focusHint").textContent=timeSpan(focus.t0,focus.t1)+" · "+cues[focus.kind];
    $("playFocus").title=pair().map(nameOf).join(" → ")+" · "+timeSpan(focus.start,focus.end);
  }
  markRange($("waveBand"),c.start,c.end);markRange($("dockBand"),c.start,c.end);markRange($("scopeRail"),lo,hi);
  $("startEdge").style.left=(c.start*10)+"%";$("endEdge").style.left=(c.end*10)+"%";
  $("startEdge").textContent=c.start.toFixed(2)+" s";$("endEdge").textContent=c.end.toFixed(2)+" s";
  $("dockTitle").textContent=groupLabel(sample.group)+" · "+snr(sample.snr)+" · "+(activeTrack?nameOf(activeTrack):scopeName());
  $("dockRange").textContent=T("推荐 ","Rec. ")+timeSpan(c.start,c.end)+(playRange!=="clip"?" · "+scopeName()+" "+timeSpan(lo,hi):"");
  $("dockPause").textContent=$("pause").textContent;$("dockPause").disabled=$("pause").disabled;
}
function paintClock(pos){
  const percent=(10*pos)+"%";
  $("waveClock").style.left=percent;$("dockCursor").style.left=percent;
  $("absoluteClock").textContent=T("播放位置 ","Position ")+pos.toFixed(2)+" / 10.00 s";
  $("dockClock").textContent=pos.toFixed(2)+" s";$("fullSeek").value=pos;
  for(const t of tiles.values()){
    t.fullBlock.cursor.style.left=percent;
    const inZoom=pos>=roi.t0 && pos<=roi.t1;
    t.zoomBlock.cursor.hidden=!inZoom;
    if(inZoom)t.zoomBlock.cursor.style.left=(100*(pos-roi.t0)/(roi.t1-roi.t0))+"%";
  }
}
function bindTimeline(){
  new ResizeObserver(drawWaveform).observe($("waveWrap"));
  new IntersectionObserver(([entry])=>{
    $("dock").hidden=entry.isIntersecting || entry.boundingClientRect.bottom>0;
  }).observe($("listening"));
  $("backPlayer").onclick=e=>{e.preventDefault();$("listening").scrollIntoView({block:"start"});};
  const slider=$("fullSeek");
  const pointerTime=e=>{
    const b=slider.getBoundingClientRect();
    seekTo(Math.max(0,Math.min(10,(e.clientX-b.left)*10/b.width)),true);
  };
  slider.onpointerdown=e=>{
    if(e.button!==0)return;
    e.preventDefault();slider.focus({preventScroll:true});slider.setPointerCapture(e.pointerId);pointerTime(e);
  };
  slider.onpointermove=e=>{if(slider.hasPointerCapture(e.pointerId))pointerTime(e);};
  slider.onpointerup=e=>{if(slider.hasPointerCapture(e.pointerId))slider.releasePointerCapture(e.pointerId);};
}


function renderProtocol(){
  const lines=[
    T("录音为模拟双麦克风房间场景，间距 4 cm。Clean 是参考麦处 50 ms 早期反射目标，Noisy 是第一支麦克风的混合信号。","The simulated rooms use two microphones spaced 4 cm apart. Clean is the 50 ms early-reflection target at the reference microphone. Noisy is the mixture at the first microphone."),
    T("SC-GTCRN 使用第一支麦克风，DC-GTCRN 和两款 DuoMask 使用同一双麦输入。DuoMask-GT 和 DuoMask-UL 均从头训练。两者的双通道分支均为 GTCRN，单通道参考分支分别使用 GTCRN 和 UL-UNAS。","SC-GTCRN uses the first microphone. DC-GTCRN and both DuoMask models use the same microphone pair. The DuoMask models were trained from scratch. They share a GTCRN two-channel branch and use GTCRN and UL-UNAS for their respective single-channel reference branches."),
    T("0–15° 样例用 SC-GTCRN、DC-GTCRN 和 Clean 定位到具体的词音或停顿，再加入两款 DuoMask。完整条件均值在下方指标区单独列出。","The small-angle excerpts were chosen by comparing SC-GTCRN and DC-GTCRN with Clean before adding the DuoMask outputs. The score panels distinguish individual recordings from complete test conditions."),
    T("各轨语谱共用 Clean 谱峰及 −80 至 0 dB 色标，使用 512 点 Hann 窗和 128 点帧移。框选试听保留全频带。","All tracks share the Clean peak and a −80 to 0 dB scale. Spectrograms use a 512-point Hann window and a 128-sample hop. Playback covers the full frequency band of the selected time interval."),
    T("A/B 匹配响度在 Clean 活动帧上计算固定增益。WAV 下载和逐轨试听使用原电平。","A/B level matching uses a fixed gain measured on Clean-active frames. Track playback and WAV downloads use the original levels."),
    T("本条 DNS3 素材编号","DNS3 source clips for this example")+" · "+sample.clean_file+" / "+sample.noise_file
  ];
  const credit=textNode("p",T("语音和噪声摘自 Microsoft DNS Challenge 3，经房间卷积、混合和模型增强。","Speech and noise excerpts come from the Microsoft DNS Challenge 3 collection and were processed by room simulation, mixing and enhancement.")+" ");
  const source=el("a");source.href="https://github.com/microsoft/DNS-Challenge/blob/master/README-DNS3.md#dataset-licenses";
  source.textContent=T("素材来源与许可","Source credits and licenses");credit.append(source);
  $("protocol").replaceChildren(...lines.map(line=>textNode("p",line)),credit);
}

const $=id=>document.getElementById(id);
const dataset=JSON.parse($("dataset").textContent),media=JSON.parse($("media").textContent);
const hosted=dataset.delivery==="files";
const originals=["GT-SC","GT-DC"],duo=["DuoMask-GT","DuoMask-UL"],modelOrder=[...originals,...duo];
const trackOrder=[...modelOrder,"Clean","Noisy"],scoreOrder=["Noisy",...modelOrder];
const fullKeys=["pesq","estoi","sisnr","sisdr","P808_MOS","OVRL","SIG","BAK"],clipKeys=["pesq","estoi","sisnr","sisdr"];
const metricNames={pesq:"PESQ-WB",estoi:"ESTOI",sisnr:"SI-SNR (dB)",sisdr:"SI-SDR (dB)",P808_MOS:"P.808 MOS",OVRL:"OVRL",SIG:"SIG",BAK:"BAK"};
const groups=Object.keys(dataset.groups);
const lastAtLevel=new Map(),lastInGroup=new Map();
let lang="zh",sample=null;
try{if(localStorage.getItem("duomask-listening-language")==="en")lang="en";}catch{}
const T=(cn,en)=>lang==="zh"?cn:en;
const fmt=(n,d)=>Number(n).toFixed(d);
const el=(tag,cls)=>{const node=document.createElement(tag);if(cls)node.className=cls;return node;};
const sig=(n,d)=>(n>=0?"+":"−")+Math.abs(n).toFixed(d);
const snr=n=>(n<0?"−":n>0?"+":"")+Math.abs(n)+" dB";
const pair=()=>[$("modelA").value,$("modelB").value];
const timeSpan=(a,b)=>a.toFixed(2)+"–"+b.toFixed(2)+" s";
function nameOf(m){return {"GT-SC":"SC-GTCRN","GT-DC":"DC-GTCRN",Clean:"Clean",Noisy:"Noisy"}[m]||m;}
function groupLabel(g){if(g==="average")return T("独立 average","Independent average");const [_,lo,hi]=g.split("_");return Number(lo)+"–"+Number(hi)+"°";}
function options(id,keys,chosen){const target=$(id);target.replaceChildren(...keys.map(k=>new Option(nameOf(k),k)));target.value=chosen;}
function staticText(){
  document.documentElement.lang=lang==="zh"?"zh-CN":"en";
  document.title=T("DuoMask · 语音增强试听","DuoMask · Speech enhancement listening");
  document.querySelectorAll("[data-en]").forEach(e=>{if(!e.dataset.zh)e.dataset.zh=e.textContent;e.textContent=T(e.dataset.zh,e.dataset.en);});
  document.querySelectorAll("[data-aria-en]").forEach(e=>{if(!e.dataset.ariaZh)e.dataset.ariaZh=e.getAttribute("aria-label");e.setAttribute("aria-label",T(e.dataset.ariaZh,e.dataset.ariaEn));});
  $("language").textContent=T("English","中文");$("language").lang=T("en","zh-CN");
}
function sampleAt(group,level){
  const choices=dataset.samples.filter(s=>s.group===group && s.snr===level);
  return lastAtLevel.get(group+"/"+level) || choices.find(s=>s.clip.focus?.first_at_snr) || choices[0];
}
function buildNav(){
  $("groups").replaceChildren(...groups.map(g=>{
    const b=el("button");b.textContent=groupLabel(g);b.dataset.group=g;b.setAttribute("aria-pressed",String(g===sample.group));
    b.onclick=()=>setSample((sampleAt(g,sample.snr)||lastInGroup.get(g)||sampleAt(g,5)).id);return b;
  }));
  const family=dataset.samples.filter(s=>s.group===sample.group);
  const levels=[...new Set(family.map(s=>s.snr))].sort((a,b)=>a-b);
  $("samples").replaceChildren(...levels.map(level=>{
    const s=sampleAt(sample.group,level),b=el("button");b.textContent=snr(level);b.dataset.sample=s.id;b.dataset.snr=String(level);
    const count=family.filter(r=>r.snr===level).length;
    b.title=count===1?T("样例 ","Recording ")+s.id+" · "+s.angle.toFixed(1)+"° · "+snr(level):snr(level)+" · "+count+T(" 条样例"," recordings");
    b.setAttribute("aria-pressed",String(level===sample.snr));b.onclick=()=>setSample(s.id);return b;
  }));
  const recordings=family.filter(s=>s.snr===sample.snr).sort((a,b)=>a.angle-b.angle);
  $("exampleRow").hidden=recordings.length===1;
  $("examples").replaceChildren(...(recordings.length===1?[]:recordings.map(s=>{
    const b=el("button");b.dataset.sample=s.id;b.textContent=s.id+" · "+s.angle.toFixed(1)+"°";
    b.setAttribute("aria-pressed",String(s.id===sample.id));b.onclick=()=>setSample(s.id);return b;
  })));
}
function modelChoices(){
  const [a,b]=pair();
  $("modelChoices").replaceChildren(...modelOrder.filter(m=>m!==a).map(m=>{
    const button=el("button");
    button.dataset.model=m;button.textContent=nameOf(m);button.setAttribute("aria-pressed",String(m===b));
    button.onclick=()=>{if(m===b)return;$("modelB").value=m;$("modelB").dispatchEvent(new Event("change"));};
    return button;
  }));
}
function sampleHeading(){
  $("sampleTitle").textContent=T("样例 ","Recording ")+sample.id+" · "+sample.angle.toFixed(1)+"° · "+snr(sample.snr);
  $("sampleMeta").textContent="RT60 "+sample.rt60.toFixed(2)+" s · "+sample.uid;
}
function deltaTable(){
  const base=$("base").value, scores=$("metricRange").value==="clip"?sample.clip.scores:sample.full;
  $("deltaBody").replaceChildren(...modelOrder.filter(m=>m!==base).map(m=>{
    const tr=el("tr"),label=el("td");label.textContent=nameOf(m);tr.append(label);
    for(const [k,d] of [["pesq",3],["estoi",2],["sisnr",2]]){
      const delta=(scores[m][k]-scores[base][k])*(k==="estoi"?100:1),td=el("td",delta>=0?"positive":"negative");
      td.textContent=sig(delta,d);tr.append(td);
    }
    return tr;
  }));
}
function scoreTable(rows,keys){
  const scroll=el("div","scroller"),table=el("table"),head=el("thead"),tr=el("tr"),body=el("tbody");
  for(const label of [T("音轨","Track"),...keys.map(k=>metricNames[k])]){const th=el("th");th.textContent=label;tr.append(th);}
  head.append(tr);table.append(head,body);
  for(const m of scoreOrder){
    const row=el("tr"),label=el("td");
    label.textContent=nameOf(m);row.append(label);
    for(const k of keys){const td=el("td");td.textContent=fmt(rows[m][k],(k==="sisnr"||k==="sisdr")?2:3);row.append(td);}
    body.append(row);
  }
  scroll.append(table);return scroll;
}
function textNode(tag,value){const e=el(tag);e.textContent=value;return e;}
function details(){
  const group=dataset.groups[sample.group];
  $("recordTables").replaceChildren(textNode("h3",T("全句正式记录","Formal recording scores")),
    textNode("p",T("全句参考指标使用完整 10 秒，DNSMOS 使用前 9.01 秒。ESTOI 原值为 0–1，差值以百分点显示。","Full-recording reference metrics use 10 s. DNSMOS uses the first 9.01 s. ESTOI scores range from 0 to 1 and differences are in percentage points.")),
    scoreTable(sample.full,fullKeys),textNode("h3",T("连续推荐片段 ","Recommended excerpt ")+timeSpan(sample.clip.start,sample.clip.end)),scoreTable(sample.clip.scores,clipKeys));
  const stratum=group.by_snr[String(sample.snr)];
  $("groupTables").replaceChildren(textNode("h3",groupLabel(sample.group)+" · "+snr(sample.snr)+" · "+stratum.count+T(" 条录音均值"," recordings")),scoreTable(stratum.scores,fullKeys),
    textNode("h3",groupLabel(sample.group)+T(" · 全部 5 档 SNR · "," · All 5 SNRs · ")+group.count.toLocaleString("en-US")+T(" 条录音均值"," recordings")),
    textNode("p",sample.group==="average"?T("独立 average 使用单独生成的 2,000 条录音，覆盖五档输入 SNR。","Independent average uses 2,000 separately generated recordings covering five input SNRs."):
      T("该夹角子集共 1,000 条；−5、0、+5、+10、+15 dB 各 200 条。","This angle bin contains 1,000 recordings, 200 at each of −5, 0, +5, +10 and +15 dB.")),
    scoreTable(group.scores,fullKeys));
  renderProtocol();
}
function showText(){
  staticText();buildNav();modelChoices();sampleHeading();deltaTable();details();resetFields();refreshTiles();updatePlayback();
}
function setSample(id,updateHash=true){
  const next=dataset.samples.find(s=>s.id===id)||dataset.samples[0];
  if(next===sample)return;
  if(sample)setIdle();
  sample=next;roiType="clip";roi=clipBox();playRange="clip";offset=sample.clip.start;phase="idle";activeTrack="";
  lastAtLevel.set(sample.group+"/"+sample.snr,sample);lastInGroup.set(sample.group,sample);
  makeTracks();setWaveform();showText();
  if(updateHash){
    const hash="#"+sample.group+"/"+sample.uid.split("_")[0];
    try{history.replaceState(null,"",hash);}catch{location.hash=hash;}
  }
}
function linkedSample(){
  return dataset.samples.find(s=>location.hash==="#"+s.group+"/"+s.uid.split("_")[0] || location.hash==="#sample-"+s.id);
}
function start(){
  staticText();
  options("base",originals,"GT-DC");options("modelA",trackOrder,"GT-DC");options("modelB",modelOrder,"GT-SC");
  bindAudio();bindSpectra();bindTimeline();
  $("scoreLink").onclick=e=>{e.preventDefault();$("sampleDetails").open=true;$("scores").scrollIntoView({block:"start"});};

  $("base").onchange=deltaTable;$("metricRange").onchange=deltaTable;
  for(const target of ["modelA","modelB"]){
    const other=target==="modelA"?"modelB":"modelA";
    $(target).onchange=()=>{
      if($(target).value===$(other).value){
        const previous=$(target).dataset.prior;
        const allowed=[...$(other).options].map(option=>option.value);
        $(other).value=allowed.includes(previous)?previous:allowed.find(track=>track!==$(target).value);
      }
      for(const k of [target,other])$(k).dataset.prior=$(k).value;
      setQueue(queue,atIndex);
      if(isPairStep(queue[atIndex])){
        if(phase==="playing" || phase==="loading")begin(queue,false,liveTime(),atIndex);
        else if(phase==="paused" || phase==="gap")activeTrack=trackFor(queue[atIndex]);
      }
      modelChoices();refreshTiles();updatePlayback();
    };
    $(target).dataset.prior=$(target).value;
  }
  $("language").onclick=()=>{
    lang=lang==="zh"?"en":"zh";try{localStorage.setItem("duomask-listening-language",lang);}catch{}
    showText();
  };
  window.addEventListener("hashchange",()=>{const s=linkedSample();if(s)setSample(s.id,false);});
  const initial=linkedSample()||dataset.samples.find(s=>s.clip.focus?.start_here)||sampleAt(groups[0],-5);
  setSample(initial.id);
}
start();

