const paths={
  layers:'M2 7l10-5 10 5-10 5z M2 12l10 5 10-5 M2 17l10 5 10-5',
  muscles:'M4 19c6 1 10-2 12-6l5-8-2-2-8 5c-4 2-7 6-7 11ZM3 21l3-3m2-3 6-6',
  exercise:'M6 6l12 12M3 8l5-5m8 18 5-5M2 5l3-3m14 20 3-3M7 11l4-4m2 10 4-4',
  json:'M8 3H6v6l-3 3 3 3v6h2M16 3h2v6l3 3-3 3v6h-2M12 11v2',
  bone:'M6 14l8-8a3 3 0 1 1 6-1 3 3 0 1 1-1 6l-8 8a3 3 0 1 1-6 1 3 3 0 1 1 1-6Z',
  more:'M3 7h3m4 0h11M3 17h11m4 0h3M10 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0m8 10a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  undo:'M9 5l-6 6 6 6M3 11h11q7 0 7 8',
  reset:'M4 10a8 8 0 1 1 1 6M4 4v6h6',
  export:'M12 15V3m-5 5 5-5 5 5M4 14v6h16v-6',
  close:'M6 6l12 12m0-12L6 18',
  down:'M5 9l7 7 7-7',
  play:'M7 4l12 8-12 8Z',
  pause:'M8 5V19M16 5V19'
}
export const icon=k=>`<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[k]}"/></svg>`
const ib=(key,label)=>`<button id="${key}" aria-label="${label}" title="${label}">${icon(key)}</button>`
const tabs=[['layers','分层'],['muscles','肌群'],['exercise','动作'],['json','JSON']]
export const views={full:'全身',face:'颅颌',neck_shoulder:'颈肩',spine:'脊柱',pelvis_legs:'下肢',back:'背面'}
export const regions={all:'全部分区',face_jaw:'面部颅颌',neck:'颈部',shoulder_arm:'肩臂手部',spine_core:'脊柱胸腹',pelvis_hip:'骨盆髋部',legs_feet:'下肢足踝'}
export const layers={superficial:'表层',mid:'中层',deep:'深层',fascia:'筋膜',bones:'骨骼',spine:'脊柱线',lr:'L / R'}
const options=(attr,obj)=>Object.entries(obj).map(([k,v])=>`<button data-${attr}="${k}">${v}</button>`).join('')
export const layout=`
<header class="glass">
 <img width="38" height="38" src="./app_icon.svg" alt="肌骨图谱">
 <div class="seg"><button id="static" class="on">静态</button><button id="motion">动作</button></div>
 <div class="seg"><button id="male" class="on">男</button><button id="female">女</button></div>
 <button id="bone" aria-label="骨骼拖拽">${icon('bone')}<span>拖骨</span></button>
 ${ib('more','显示设置')}
</header>
<div id="field">
 <canvas id="canvas" aria-label="触控肌骨模型"></canvas>
 <div class="vignette"></div>
 <div id="lr" hidden><span>R</span><span>L</span></div>
</div>
<div id="hud">
 <nav id="views" class="glass">${options('view',views)}</nav>
 <div id="status"><span id="modeLabel">标准中立位</span><small id="caption"></small></div>
 <div id="editor" class="glass">${ib('undo','撤销')}${ib('reset','归零中立')}${ib('export','复制导出 JSON')}</div>
 <div id="loading" class="glass" role="progressbar" aria-label="载入图谱" aria-valuemin="0" aria-valuemax="100">
   <div><span id="loadLabel">载入骨骼</span><b id="loadValue"></b></div>
   <i><span id="loadFill"></span></i>
 </div>
 <div id="legend"><span id="low">缩短</span><i></i><span id="high">拉长</span></div>
</div>
<div id="tray">
 <section id="drawer" class="glass" hidden>
  <div class="heading"><h2 id="title"></h2><button id="fold" aria-label="收起面板">${icon('down')}</button></div>
  <div id="scroll">
   <section id="layers" hidden>
    <div class="seg">${options('preset',{all:'全肌肉',peel:'剥表层',inner:'仅深层',bones:'纯骨骼'})}</div>
    <label class="line">不透明度<input id="opacity" type="range" min="0" max="100" value="100"><b id="opacityText">100%</b></label>
    <div id="switches">${options('layer',layers)}</div>
    <div class="line">着色模式<div class="seg">${options('color',{length:'长度',tension:'张力',active:'激活度'})}</div></div>
    <button class="soft wide" id="reveal">恢复隐藏与单独显示</button>
   </section>
   <section id="muscles" hidden>
    <div class="line"><input id="search" type="search" aria-label="查找肌肉" placeholder="中文 / English"><select id="region" aria-label="分区">${Object.entries(regions).map(([k,v])=>`<option value="${k}">${v}</option>`).join('')}</select></div>
    <div class="seg">${options('rank',{short:'紧缩',long:'拉长',pair:'不对称'})}</div>
    <div id="results"></div><button id="next" class="soft wide">显示更多</button>
   </section>
   <section id="exercise" hidden>
    <p>点选后下载标准动作，最近两项保留在内存中。</p>
    <div id="cards"></div>
   </section>
   <section id="json" hidden>
    <div class="line"><button id="template" class="soft">复制 AI 隐私模板</button><button id="fileButton">选择文件</button><button id="clearText">清空</button></div>
    <input type="file" id="file" accept=".json,.txt,application/json,text/plain" hidden>
    <textarea id="input" rows="3" placeholder="粘贴 AI 回复或体态 JSON" spellcheck="false" autocapitalize="none"></textarea>
    <div class="line"><div class="seg"><button id="overlay" class="on">叠加</button><button id="replace">替换</button></div><button id="clamp" class="switch on">ROM 夹紧</button></div>
    <div id="preview"></div>
    <div class="line"><button id="jsonOut" class="soft">复制当前 JSON</button><button id="apply" class="primary" disabled>应用到 3D</button></div>
   </section>
   <section id="settings" hidden>
    <div class="line"><button id="theme" class="soft">切换深色</button><label class="line">亮度<input id="brightness" type="range" min="60" max="180" value="112"></label></div>
    <div class="seg"><button data-ratio="1.25">省电流畅 1.25×</button><button data-ratio="1.75" class="on">标准清晰 1.75×</button></div>
    <p>单指旋转，双指缩放或平移。打开拖骨后，按住骨骼移动。点按肌肉可调节长度。模型仅供学习。</p>
    <button id="stats" class="wide soft">性能采样</button>
   </section>
   <section id="monitor" hidden>
    <p>重置后收起面板并操作模型。再次打开可查看实际提交帧数。显存为缓冲区估算，非设备测量。</p>
    <div id="readings"></div>
    <div class="line"><button id="restart">重置采样</button><button id="compare">合批对比</button><button id="copyStats" class="soft">复制数据</button></div>
   </section>
   <section id="manual" hidden><p>浏览器未允许自动复制，请长按并全选复制。</p><textarea id="copyArea" rows="5" readonly></textarea></section>
  </div>
 </section>
 <section id="adjust" class="glass" hidden>
  <div class="line"><strong id="muscleName"></strong><b id="reading"></b>${ib('close','关闭调节')}</div>
  <div class="line" id="lengthControls"><button id="minus">− 缩短</button><input id="length" type="range" min="-15" max="18" step="0.1" aria-label="肌肉长度变化百分比"><button id="plus">＋ 拉长</button></div>
  <div class="line"><button class="soft" id="clearMuscle">重置本肌</button><button id="hide">隐藏</button><button id="solo">单独显示</button></div>
  <small id="limit"></small>
 </section>
 <section id="player" class="glass" hidden>
  <div class="line"><b id="exerciseName"></b><div class="seg"><button data-speed="0.25">0.25×</button><button data-speed="0.5">0.5×</button><button data-speed="1">1×</button></div></div>
  <div class="line"><button id="play" class="primary" aria-label="暂停">${icon('pause')}</button><input id="phase" type="range" min="0" max="1000" step="1" aria-label="动作周期"><small id="percent">0%</small></div>
 </section>
</div>
<nav id="tabs" class="glass">${tabs.map(([k,v])=>`<button data-tab="${k}">${icon(k)}${v}</button>`).join('')}</nav>
<div id="message" class="glass" role="status" hidden></div>
<div id="failure" class="glass" hidden><p></p><button class="primary" id="retry">重新加载</button></div>
`
