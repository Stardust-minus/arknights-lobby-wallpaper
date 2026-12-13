// panel.js — the page's own settings panel (every choice of the wallpaper is made here; Wallpaper Engine shows no
// controls): a drawer on the right in the client's UI style (its own fonts: Novecento wide, NotoSansHans, Source Han
// Sans Heavy, Bender — assets/ui/fonts), opened by a double click on the desktop or the button at the top right.
// Tabs: 助理立绘 (operators as the client's portrait cards → an operator's outfits, static / dynamic, ★ for the
// rotation list), 大厅背景, 背景音乐, 设置 (立绘大小 / 立绘背景大小 with 联动, display, rotation, interface).
//
// Mouse only (Wallpaper Engine passes no keyboard): an on-screen keyboard types the search (pinyin initials, English
// names), profession / A–Z / 动态 / 收藏 filters; every list scrolls with the rail (▲ / ▼, its thumb dragged, a press on
// its track) or by dragging the list. Drags never read MouseEvent.buttons (Wallpaper Engine's forwarded moves may not
// carry it): a drag is from mousedown to mouseup. 调整立绘: the panel folds away for a toolbar; dragging the screen
// moves the illustration (立绘位置), − / + resize it. The drawer scales with the screen: 1 em = 16 px at 1080 px of
// height, times 「面板大小」.
import { assetUrl } from './util/load.js';
import { initials, comparePinyin } from './util/pinyin.js';

const RARITY = { 6: '#ff7f27', 5: '#ffcf2d', 4: '#d3a8ff', 3: '#3fb6ff', 2: '#d0e35a', 1: '#cfcfcf' };
const PROFS = [['PIONEER', '先锋'], ['WARRIOR', '近卫'], ['TANK', '重装'], ['SNIPER', '狙击'], ['CASTER', '术师'], ['MEDIC', '医疗'], ['SUPPORT', '辅助'], ['SPECIAL', '特种']];
const FONT = (f) => assetUrl(`ui/fonts/${f}`);
const CN = 'AkSans,"Microsoft YaHei UI","Microsoft YaHei","PingFang SC","Noto Sans CJK SC",sans-serif';
const HV = `AkHeavy,${CN}`;
const EN = 'AkNove,"Bahnschrift","Segoe UI",sans-serif';
const NUM = 'AkNum,AkNove,"Bahnschrift",sans-serif';

const CSS = `
@font-face{font-family:AkNove;src:url("${FONT('Novecentowide-Bold.otf')}");font-weight:700}
@font-face{font-family:AkNove;src:url("${FONT('Novecentowide-Medium.otf')}");font-weight:400 600}
@font-face{font-family:AkSans;src:url("${FONT('NotoSansHans-Medium.otf')}")}
@font-face{font-family:AkHeavy;src:url("${FONT('SourceHanSansCN-Heavy.otf')}")}
@font-face{font-family:AkNum;src:url("${FONT('JovannyLemonad-Bender.otf')}")}

#akp-btn{position:fixed;right:.9em;top:.9em;width:2.7em;height:2.7em;box-sizing:border-box;z-index:31;cursor:pointer;opacity:.45;
 display:flex;flex-direction:column;align-items:center;justify-content:center;gap:.3em;background:rgba(20,20,20,.78);
 border:1px solid rgba(255,255,255,.3);transition:opacity .2s;user-select:none}
#akp-btn:hover,#akp-btn.on{opacity:1}
#akp-btn.hid{opacity:0;pointer-events:none;transition:opacity .6s}
#akp-btn.on{background:transparent;border-color:transparent}
#akp-btn i{display:block;width:1.25em;height:.14em;background:#f0f0f0;transition:transform .22s,opacity .22s}
#akp-btn.on i:nth-child(1){transform:translateY(.44em) rotate(45deg)}
#akp-btn.on i:nth-child(2){opacity:0}
#akp-btn.on i:nth-child(3){transform:translateY(-.44em) rotate(-45deg)}

#akp{--bl:#0098dc;--yl:#ffd802;--ln:rgba(255,255,255,.08);--c1:#262626;--c2:#303030;--t2:#a2a2a2;--t3:#666;
 position:fixed;top:0;right:0;bottom:0;width:40em;max-width:100vw;box-sizing:border-box;z-index:30;display:flex;flex-direction:column;
 color:#f2f2f2;font-family:${CN};line-height:1.45;user-select:none;
 background:repeating-linear-gradient(135deg,rgba(255,255,255,.018) 0 .12em,transparent .12em .5em),linear-gradient(180deg,rgba(26,26,26,.97),rgba(16,16,16,.98));
 border-left:1px solid rgba(255,255,255,.1);box-shadow:-1.2em 0 3em rgba(0,0,0,.5);
 transform:translateX(102%);visibility:hidden;transition:transform .24s cubic-bezier(.2,.7,.2,1),visibility 0s .24s}
#akp.open{transform:none;visibility:visible;transition:transform .24s cubic-bezier(.2,.7,.2,1)}
#akp *{box-sizing:border-box}
#akp img,#akp .opc,#akp .card,#akp .bgc{-webkit-user-drag:none;user-select:none}

#akp .top{display:flex;align-items:stretch;gap:.9em;padding:1em 4.6em 0 1.2em}
#akp .back{width:3.4em;height:2.8em;flex:none;display:flex;align-items:center;justify-content:center;cursor:pointer;
 background:#2b2b2b;border:1px solid rgba(255,255,255,.14)}
#akp .back::before{content:'';border-style:solid;border-width:.55em .85em .55em 0;border-color:transparent #f2f2f2 transparent transparent;margin-right:.15em}
#akp .back:hover{background:#3a3a3a}
#akp .ttl{display:flex;flex-direction:column;justify-content:center;min-width:0}
#akp .ttl b{font:1.45em/1.1 ${HV};letter-spacing:.04em}
#akp .ttl i{font:700 .56em/1.5 ${EN};font-style:normal;letter-spacing:.3em;color:var(--t3)}

#akp .tabs{display:grid;grid-template-columns:repeat(4,1fr);gap:.25em;margin:1em 1.2em 0}
#akp .tab{height:3.1em;padding:0 .8em;display:flex;flex-direction:column;justify-content:center;cursor:pointer;background:var(--c1);
 border-bottom:.16em solid transparent;color:#ddd}
#akp .tab b{font-size:1em;font-weight:normal;line-height:1.2}
#akp .tab i{font:700 .5em/1.4 ${EN};font-style:normal;letter-spacing:.24em;color:var(--t3)}
#akp .tab:hover{background:var(--c2)}
#akp .tab.on{background:#ececec;color:#111;border-bottom-color:var(--bl)}
#akp .tab.on i{color:#555}

#akp .now{display:flex;align-items:center;gap:.8em;margin:.8em 1.2em 0;padding:.45em .6em .45em .45em;background:var(--c1);
 border-left:.22em solid var(--bl);cursor:pointer}
#akp .now:hover{background:var(--c2)}
#akp .now .av{width:3.1em;height:3.1em;object-fit:cover;flex:none;background:#333}
#akp .now .t{flex:1;min-width:0}
#akp .now .t i{display:block;font:700 .5em/1.5 ${EN};font-style:normal;letter-spacing:.26em;color:var(--t3)}
#akp .now .t b{display:block;font:1.02em/1.25 ${HV};white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#akp .now .t span{display:block;font-size:.72em;color:var(--t2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#akp .now .m{flex:none;max-width:12em;text-align:right;font-size:.68em;color:#ccc;line-height:1.65}
#akp .now .m div{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#akp .now .m em{font:700 .8em ${EN};font-style:normal;letter-spacing:.14em;color:var(--t3);margin-right:.6em}
#akp .tag{flex:none;font-size:.64em;padding:.12em .55em;background:#e9e9e9;color:#111}
#akp .tag.d{background:var(--bl);color:#fff}

#akp .main{flex:1;min-height:0;display:flex;margin-top:.8em}
#akp .body{flex:1;min-width:0;overflow-y:auto;overflow-x:hidden;padding:.2em .6em 1.2em 1.2em;scrollbar-width:none}
#akp .body::-webkit-scrollbar{display:none}
#akp .body.drag{cursor:grabbing}
#akp .rail{flex:none;width:1.5em;display:flex;flex-direction:column;gap:.2em;padding:.2em .35em 1.2em 0;box-sizing:content-box}
#akp .rail.off{visibility:hidden}
#akp .rb{height:2.2em;flex:none;display:flex;align-items:center;justify-content:center;background:var(--c1);cursor:pointer;border:1px solid rgba(255,255,255,.1)}
#akp .rb:hover{background:#3b3b3b}
#akp .rb::before{content:'';border-style:solid;border-color:transparent}
#akp .rb.up::before{border-width:0 .32em .45em .32em;border-bottom-color:#eee}
#akp .rb.dn::before{border-width:.45em .32em 0 .32em;border-top-color:#eee}
#akp .rb.dis{opacity:.25;pointer-events:none}
#akp .trk{flex:1;position:relative;background:rgba(255,255,255,.05);cursor:pointer}
#akp .thumb{position:absolute;left:0;right:0;background:#8a8a8a;min-height:1.6em}
#akp .trk:hover .thumb{background:#c8c8c8}
#akp .page{flex:none;font:.52em ${NUM};color:var(--t2);text-align:center;letter-spacing:0;white-space:nowrap;overflow:hidden}

#akp .bar{display:flex;flex-wrap:wrap;gap:.3em;align-items:center;margin-bottom:.45em}
#akp .search{flex:1;min-width:8em;height:2.5em;padding:0 .8em;background:#0e0e0e;border:1px solid rgba(255,255,255,.16);
 color:#eee;font-size:.78em;display:flex;align-items:center;overflow:hidden;white-space:nowrap;cursor:text}
#akp .search .qp{color:#6f6f6f;overflow:hidden;text-overflow:ellipsis}
#akp .search .caret{flex:none;width:1px;height:1.2em;background:#eee;margin-left:1px;animation:akp-blink 1s steps(1) infinite}
@keyframes akp-blink{50%{opacity:0}}
#akp .chip{height:2.5em;padding:0 .95em;display:inline-flex;align-items:center;gap:.35em;background:var(--c1);
 border:1px solid rgba(255,255,255,.1);color:#ddd;font-size:.78em;cursor:pointer;white-space:nowrap}
#akp .chip:hover{background:var(--c2)}
#akp .chip.on{background:#ececec;border-color:#ececec;color:#111}
#akp .chip small{font:.9em ${NUM};opacity:.7}
#akp .count .chip{height:2.1em;font-size:1.15em;padding:0 .8em}
#akp .profs{display:grid;grid-template-columns:repeat(8,1fr);gap:.25em;margin-bottom:.4em}
#akp .prof{height:2.3em;display:flex;align-items:center;justify-content:center;background:#121212;border:1px solid rgba(255,255,255,.12);cursor:pointer}
#akp .prof img{width:1.55em;height:1.55em;object-fit:contain;filter:invert(1)}
#akp .prof:hover{border-color:rgba(255,255,255,.4)}
#akp .prof.on{background:#ececec;border-color:#ececec}
#akp .prof.on img{filter:none}
#akp .letters{display:grid;grid-template-columns:repeat(23,1fr);gap:.12em;margin-bottom:.8em}
#akp .letter{height:1.9em;display:flex;align-items:center;justify-content:center;font:700 .7em ${EN};color:#cfcfcf;background:var(--c1);cursor:pointer}
#akp .letter:hover{background:#3a3a3a}
#akp .letter.on{background:#ececec;color:#111}
#akp .letter.off{opacity:.18;pointer-events:none}
#akp .count{display:flex;align-items:center;gap:.6em;font-size:.66em;color:var(--t2);margin:0 0 .6em}
#akp .count .ln{flex:1;height:1px;background:var(--ln)}
#akp .empty{padding:3em 0;text-align:center;color:var(--t3);font-size:.85em}

#akp .ops{display:grid;grid-template-columns:repeat(5,1fr);gap:.55em .45em}
#akp .opc{position:relative;aspect-ratio:1/2;cursor:pointer;background:linear-gradient(#3a3a3a,#1d1d1d);overflow:hidden;min-width:0}
#akp .opc>img.pt{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;transition:transform .2s}
#akp .opc:hover>img.pt{transform:scale(1.05)}
#akp .opc .pf{position:absolute;left:0;top:0;width:1.45em;height:1.45em;background:#000;padding:.12em}
#akp .opc .pf img{width:100%;height:100%;display:block;filter:invert(1)}
#akp .opc .dyb{position:absolute;right:0;top:0;background:#ececec;color:#111;font-size:.52em;padding:.1em .45em}
#akp .opc .nb{position:absolute;left:0;right:0;bottom:0;padding:1.6em .4em .35em;background:linear-gradient(rgba(0,0,0,0),rgba(0,0,0,.92) 55%);
 border-bottom:.22em solid var(--rc,#888)}
#akp .opc .st{font-size:.5em;letter-spacing:.02em;color:var(--yl);line-height:1.2}
#akp .opc .nm{font:.74em/1.3 ${HV};white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#akp .opc.sel{outline:.18em solid var(--bl);outline-offset:-.18em}
#akp .opc .cur{position:absolute;right:0;bottom:.22em;display:none;background:var(--bl);color:#fff;font-size:.5em;padding:.1em .45em}
#akp .opc.sel .cur{display:block}
#akp .ph{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font:700 1.5em ${EN};color:#555}

#akp .dhd{display:flex;align-items:center;gap:.8em;margin:-.2em -.6em .9em -1.2em;padding:.2em .6em .7em 1.2em;position:sticky;top:-.2em;z-index:2;
 background:linear-gradient(rgba(20,20,20,.98) 82%,rgba(20,20,20,0))}
#akp .dhd .pfi{width:2.5em;height:2.5em;flex:none;background:#000;padding:.25em}
#akp .dhd .pfi img{width:100%;height:100%;display:block;filter:invert(1)}
#akp .dhd .t{flex:1;min-width:0}
#akp .dhd .t b{font:1.4em/1.15 ${HV};margin-right:.4em}
#akp .dhd .t .st{font-size:.72em;color:var(--yl)}
#akp .dhd .t i{display:block;font:700 .58em/1.6 ${EN};font-style:normal;letter-spacing:.16em;color:var(--t2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}

#akp .cards{display:grid;grid-template-columns:repeat(4,1fr);gap:.9em .5em}
#akp .card{min-width:0;position:relative}
#akp .card .pic{position:relative;aspect-ratio:1/2;overflow:hidden;cursor:pointer;background:linear-gradient(#3a3a3a,#1d1d1d)}
#akp .card .pic>img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;transition:transform .25s}
#akp .card .pic:hover>img{transform:scale(1.04)}
#akp .card .cap{position:absolute;left:0;right:0;bottom:0;padding:2em .5em .45em;background:linear-gradient(rgba(0,0,0,0),rgba(0,0,0,.92) 60%)}
#akp .card .cap b{display:block;font:.78em/1.3 ${HV};white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#akp .card .cap span{display:block;font-size:.56em;color:#b5b5b5;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#akp .card .cur{position:absolute;left:0;top:0;display:none;background:var(--bl);color:#fff;font-size:.54em;padding:.12em .5em}
#akp .card.sel .cur{display:block}
#akp .card.sel .pic{outline:.18em solid var(--bl);outline-offset:-.18em}
#akp .card .fav{position:absolute;right:0;top:0;width:2em;height:2em;display:flex;align-items:center;justify-content:center;
 font-size:.9em;color:rgba(255,255,255,.55);text-shadow:0 0 .3em #000,0 0 .2em #000;cursor:pointer}
#akp .card .fav:hover{color:#fff}
#akp .card .fav.on{color:var(--yl)}
#akp .card .mode{position:absolute;right:0;bottom:0;font-size:.54em;padding:.1em .45em;background:#ececec;color:#111}
#akp .card .mode.d{background:var(--bl);color:#fff}
#akp .seg{display:flex;margin-top:.3em;gap:.15em}
#akp .seg div{flex:1;height:2.1em;display:flex;align-items:center;justify-content:center;gap:.35em;font-size:.68em;cursor:pointer;
 background:var(--c1);color:#ccc}
#akp .seg div:hover{background:#3a3a3a}
#akp .seg div.d:not(.no)::before{content:'';width:.42em;height:.42em;background:var(--bl)}
#akp .seg div.on{background:#ececec;color:#111}
#akp .seg div.d.on{background:var(--bl);color:#fff}
#akp .seg div.d.on::before{background:#fff}
#akp .seg div.no{opacity:.2;pointer-events:none}

#akp .bgs{display:grid;grid-template-columns:repeat(2,1fr);gap:1em .6em}
#akp .bgc{cursor:pointer;min-width:0;background:var(--c1)}
#akp .bgc:hover{background:var(--c2)}
#akp .bgc .pic{position:relative;aspect-ratio:16/9;overflow:hidden;background:#1d1d1d}
#akp .bgc .pic>img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;transition:transform .3s}
#akp .bgc:hover .pic>img{transform:scale(1.04)}
#akp .bgc .nb{display:flex;align-items:baseline;gap:.6em;padding:.45em .6em .1em;min-width:0}
#akp .bgc .nb b{font:.95em ${HV};flex:none}
#akp .bgc .nb i{font:700 .5em ${EN};font-style:normal;letter-spacing:.16em;color:var(--t3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#akp .bgc .live{position:absolute;left:0;top:0;display:none;background:var(--bl);color:#fff;font-size:.54em;padding:.12em .5em}
#akp .bgc.live .live{display:block}
#akp .bgc.sel{outline:.18em solid var(--bl);outline-offset:-.18em}
#akp .bgc .ds{font-size:.62em;color:var(--t2);padding:0 .65em;line-height:1.55;height:3.1em;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
#akp .bgc .mu{font-size:.62em;color:#cfcfcf;padding:.3em .65em .55em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#akp .modes{display:grid;grid-template-columns:1fr 1fr;gap:.4em;margin-bottom:1em}
#akp .mcard{padding:.65em .85em;background:var(--c1);cursor:pointer;border-left:.22em solid transparent}
#akp .mcard:hover{background:var(--c2)}
#akp .mcard b{display:block;font-size:.88em;font-weight:normal}
#akp .mcard span{display:block;font-size:.62em;color:var(--t2)}
#akp .mcard.on{background:#ececec;color:#111;border-left-color:var(--bl)}
#akp .mcard.on span{color:#555}

#akp .vol{display:flex;align-items:center;gap:.9em;padding:.8em .9em;background:var(--c1);margin-bottom:.8em}
#akp .vol b{font-weight:normal;font-size:.85em;flex:none}
#akp .tr{display:flex;align-items:center;gap:.8em;padding:.6em .7em;margin-bottom:.2em;background:var(--c1);cursor:pointer}
#akp .tr:hover{background:var(--c2)}
#akp .tr .no{font:1.1em ${NUM};color:var(--t3);width:1.8em;flex:none}
#akp .tr .nm{flex:1;min-width:0}
#akp .tr .nm b{display:block;font-weight:normal;font-size:.9em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#akp .tr .nm span{display:block;font-size:.62em;color:var(--t2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#akp .tr.sel{background:#ececec;color:#111}
#akp .tr.sel .nm span,#akp .tr.sel .no{color:#555}
#akp .eq{display:none;align-items:flex-end;gap:.12em;height:1em;flex:none}
#akp .eq i{width:.2em;background:var(--bl);animation:akp-eq .9s ease-in-out infinite alternate}
#akp .eq i:nth-child(2){animation-delay:-.3s}
#akp .eq i:nth-child(3){animation-delay:-.6s}
#akp .tr.play .eq{display:flex}
@keyframes akp-eq{from{height:.2em}to{height:1em}}

#akp h5{display:flex;align-items:center;gap:.7em;margin:1.3em 0 .35em;font:700 .58em ${EN};letter-spacing:.28em;color:var(--t2)}
#akp h5 em{font:normal 1.5em ${CN};font-style:normal;letter-spacing:.1em;color:#ddd}
#akp h5:first-child{margin-top:0}
#akp h5::after{content:'';flex:1;height:1px;background:var(--ln)}
#akp .orow{display:flex;align-items:center;gap:.9em;padding:.65em .8em;margin-bottom:.2em;background:var(--c1)}
#akp .orow .lb{flex:1;min-width:0}
#akp .orow .lb b{display:block;font-weight:normal;font-size:.86em}
#akp .orow .lb span{display:block;font-size:.6em;color:var(--t2)}
#akp .orow .sl{flex:none;width:11em}
#akp .tg{display:flex;flex:none;gap:.12em}
#akp .tg div{width:3.4em;height:2.1em;display:flex;align-items:center;justify-content:center;font:700 .62em ${EN};letter-spacing:.12em;
 background:#141414;color:#888;cursor:pointer}
#akp .tg div:hover{color:#fff}
#akp .tg div.on{background:#ececec;color:#111}
#akp .tg div.on.y{background:var(--bl);color:#fff}
#akp .val{flex:none;min-width:3.4em;text-align:right;font:1.05em ${NUM};color:#fff}
#akp .rst{flex:none;height:2.1em;padding:0 .8em;display:flex;align-items:center;font-size:.66em;background:#141414;color:#ccc;cursor:pointer}
#akp .rst:hover{color:#fff;background:#3a3a3a}
#akp .sl{position:relative;flex:1;min-width:4em;height:1.9em;cursor:pointer}
#akp .sl .tk{position:absolute;left:0;right:0;top:50%;height:.22em;margin-top:-.11em;background:rgba(255,255,255,.2);pointer-events:none}
#akp .sl .fl{height:100%;width:0;background:var(--bl)}
#akp .sl .kn{position:absolute;top:50%;left:0;width:.75em;height:1.3em;margin:-.65em 0 0 -.375em;background:#f2f2f2;pointer-events:none}
#akp .sl:hover .kn,#akp .sl.drag .kn{background:#fff;box-shadow:0 0 0 .18em rgba(0,152,220,.5)}
#akp .steps{display:flex;gap:.12em;flex:none}
#akp .steps div{width:2em;height:2em;display:flex;align-items:center;justify-content:center;background:#141414;color:#ddd;cursor:pointer;font:700 .9em ${EN}}
#akp .steps div:hover{background:#3a3a3a;color:#fff}
#akp .info{margin-top:1.2em;font-size:.58em;color:var(--t3);line-height:1.8}

#akp .kb{display:grid;grid-template-columns:repeat(20,1fr);gap:.2em;margin:-.1em 0 .6em;padding:.45em;background:#111;border:1px solid rgba(255,255,255,.1)}
#akp .kb div{grid-column:span 2;height:2.3em;display:flex;align-items:center;justify-content:center;background:#2c2c2c;color:#eee;
 font:700 .8em ${EN};cursor:pointer;border-bottom:.12em solid #1a1a1a}
#akp .kb div:hover{background:#444}
#akp .kb div:active{background:var(--bl)}
#akp .kb .sp{grid-column:span 1;background:transparent;border:0;pointer-events:none}
#akp .kb .w3{grid-column:span 3}
#akp .kb .w4{grid-column:span 4;font:.72em ${CN}}
#akp .kb .ok{background:var(--bl)}
#akp .search.kbon{border-color:var(--bl)}
#akp .chip.kbt{padding:0 .7em}
#akp .pos{display:flex;gap:.12em;flex:none}
#akp .pos div{height:2.1em;padding:0 .8em;display:flex;align-items:center;font-size:.66em;background:#141414;color:#ccc;cursor:pointer}
#akp .pos div:hover{color:#fff;background:#3a3a3a}
#akp .pos div.go{background:var(--bl);color:#fff}

#akp .ft{display:flex;justify-content:space-between;gap:1em;padding:.6em 1.2em;border-top:1px solid var(--ln);color:var(--t3);font-size:.6em}

#akp-adj{position:fixed;left:50%;top:1em;transform:translateX(-50%);z-index:32;display:none;align-items:center;gap:.6em;padding:.6em .8em;
 background:rgba(20,20,20,.94);border:1px solid rgba(255,255,255,.14);border-left:.22em solid #0098dc;color:#f2f2f2;
 font-family:${CN};user-select:none;box-shadow:0 .6em 2em rgba(0,0,0,.5);white-space:nowrap}
#akp-adj.on{display:flex}
#akp-adj .t{display:flex;flex-direction:column;margin-right:.4em}
#akp-adj .t b{font:1.1em/1.2 ${HV}}
#akp-adj .t span{font-size:.7em;color:#a2a2a2}
#akp-adj .g{display:flex;align-items:center;gap:.15em}
#akp-adj .g em{font:normal .75em ${CN};color:#a2a2a2;margin-right:.35em}
#akp-adj .b{min-width:2.5em;height:2.5em;padding:0 .7em;display:flex;align-items:center;justify-content:center;background:#2c2c2c;cursor:pointer;font-size:.95em}
#akp-adj .b:hover{background:#444}
#akp-adj .b.go{background:#0098dc}
#akp-adj .v{min-width:3.6em;text-align:center;font:1.15em ${NUM}}
#akp-adj .sep{width:1px;height:2em;background:rgba(255,255,255,.12);margin:0 .3em}
body.akp-adjusting{cursor:move}
`;

/**
 * A drag from a mousedown to the next mouseup (anywhere): moves in between go to onMove. Not MouseEvent.buttons —
 * Wallpaper Engine's forwarded moves may not carry it; a browser's do, so a move without the button after one with it
 * ends the drag (a release outside the window).
 */
function track(onMove, onEnd) {
  let saw = false, done = false;
  const mv = (e) => { if (e.buttons & 1) saw = true; else if (saw) { end(e); return; } onMove(e); };
  const end = (e) => {
    if (done) return; done = true;
    removeEventListener('mousemove', mv, true); removeEventListener('mouseup', end, true); removeEventListener('blur', end);
    onEnd?.(e);
  };
  addEventListener('mousemove', mv, true); addEventListener('mouseup', end, true); addEventListener('blur', end);
}

const KEYS = ['QWERTYUIOP', 'ASDFGHJKL', 'ZXCVBNM'];

const el = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    else if (k === 'style' && v && typeof v === 'object') { for (const [sk, sv] of Object.entries(v)) e.style.setProperty(sk, sv); }
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k.nodeType ? k : document.createTextNode(String(k)));
  return e;
};

/** A thumbnail, loaded when it scrolls near; a letter in its place when there is none. */
function thumb(path, fallback = '', cls = '') {
  if (!path) return el('div', { class: 'ph' }, fallback);
  return el('img', { class: cls || false, src: assetUrl(path), loading: 'lazy', decoding: 'async', alt: '', draggable: 'false' });
}

/** The tracks with audio, one per recording (activity aliases of a bank share it). */
function uniqueTracks(musics) {
  const seen = new Set();
  return (musics || []).filter((m) => m.loop && !seen.has(m.loop) && seen.add(m.loop));
}

const stars = (n) => '★'.repeat(Math.max(0, Math.min(6, n || 0)));
const pct = (x) => `${Math.round(x * 100)}%`;

export class Panel {
  /**
   * @param {any} catalog @param {import('./settings.js').Settings} settings
   * @param {{status?: () => {bg?: string|null, music?: string|null}}} [opts] what the scene shows now (random / follow)
   */
  constructor(catalog, settings, opts = {}) {
    this.c = catalog; this.s = settings;
    this.status = opts.status || (() => ({}));
    this.tab = 'illust';
    this.query = '';
    this.view = null;            // charId whose outfits are shown, else the operator grid
    this.filter = 'all';         // 'all' | 'dyn' | 'fav'
    this.sort = 'rarity';        // 'rarity' | 'name'
    this.prof = null;
    this.letter = null;
    this.binds = [];
    this.suppressUntil = 0;
    this.scrollMemo = {};        // tab / view → scrollTop
    this.kbOpen = false;         // the on-screen keyboard under the search box
    this.adjusting = false;      // 调整立绘

    this.musicById = new Map((catalog.musics || []).map((m) => [m.id, m]));
    this.tracks = uniqueTracks(catalog.musics);
    this.trackOf = (id) => { const m = this.musicById.get(id); return m && m.loop ? this.tracks.find((t) => t.loop === m.loop) : null; };
    this.illById = new Map();
    this.ops = (catalog.operators || []).map((o) => {
      const ini = initials(o.name);
      const op = {
        ...o, ini, letter: ini[0] || '#', nDyn: (o.illusts || []).filter((i) => i.dynamic).length,
        key: `${o.name || ''} ${ini} ${o.appellation || ''} ${o.charId} ${(o.illusts || []).map((i) => `${i.label || ''} ${i.brand || ''}`).join(' ')}`.toLowerCase(),
      };
      for (const il of o.illusts || []) this.illById.set(il.id, { op, il });
      return op;
    });
    this.byRarity = [...this.ops].sort((a, b) => (b.rarity || 0) - (a.rarity || 0) || comparePinyin(a.name, b.name));
    this.byName = [...this.ops].sort((a, b) => comparePinyin(a.name, b.name));

    document.head.append(el('style', {}, CSS));
    this.root = el('div', { id: 'akp' });
    this.backEl = el('div', { class: 'back', title: '返回', onclick: () => this._back() });
    const top = el('div', { class: 'top' }, this.backEl, el('div', { class: 'ttl' }, el('b', {}, '大厅设置'), el('i', {}, 'HOME SETTINGS')));
    this.tabsEl = el('div', { class: 'tabs' });
    for (const [k, t, en] of [['illust', '助理立绘', 'ASSISTANT'], ['bg', '大厅背景', 'BACKGROUND'], ['music', '背景音乐', 'MUSIC'], ['opt', '设置', 'SETTINGS']]) {
      this.tabsEl.append(el('div', { class: 'tab', 'data-t': k, onclick: () => { this._memo(); this.tab = k; this.render(); } }, el('b', {}, t), el('i', {}, en)));
    }
    this.nowEl = el('div', { class: 'now', title: '查看这名干员的全部服装', onclick: () => this._goCurrent() });
    this.body = el('div', { class: 'body' });
    this.rail = this._rail(this.body);
    const ft = el('div', { class: 'ft' }, el('span', {}, '双击桌面空白处或点右上角按钮 打开 / 关闭'), el('span', {}, '右侧 ▲ ▼ 翻页，点滚动条可跳转'));
    this.root.append(top, this.tabsEl, this.nowEl, el('div', { class: 'main' }, this.body, this.rail.el), ft);
    this.btn = el('div', { id: 'akp-btn', title: '大厅设置', onclick: (e) => { e.stopPropagation(); this.toggle(); } }, el('i'), el('i'), el('i'));
    this.adj = this._adjustBar();
    // the button folds away BTN_HIDE ms after the last press (panel closed); a press anywhere brings it back (moves do
    // not: the desktop's own mouse use would keep it up)
    const BTN_HIDE = 5000;
    this.revealBtn = () => {
      this.btn.classList.remove('hid');
      clearTimeout(this._btnT);
      this._btnT = setTimeout(() => { if (!this.isOpen) this.btn.classList.add('hid'); }, BTN_HIDE);
    };
    window.addEventListener('mousedown', () => this.revealBtn(), true);
    document.body.append(this.root, this.btn, this.adj.el);

    this.root.addEventListener('mousedown', (e) => e.stopPropagation());
    this.root.addEventListener('dblclick', (e) => e.stopPropagation());
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { if (this.adjusting) this.endAdjust(); else if (this.kbOpen && this.isOpen) this._kb(false); else this.close(); return; }
      // a physical keyboard types into the search too, where the page gets keys (a browser; not Wallpaper Engine)
      if (!this.isOpen || this.tab !== 'illust' || this.view || this.filter === 'fav' || e.ctrlKey || e.metaKey || e.altKey) return;
      if (/^[a-z0-9]$/i.test(e.key)) { e.preventDefault(); this._type((q) => q + e.key.toLowerCase()); }
      else if (e.key === 'Backspace') { e.preventDefault(); this._type((q) => q.slice(0, -1)); }
      else if (e.key === ' ') { e.preventDefault(); this._type((q) => (q && !q.endsWith(' ') ? q + ' ' : q)); }
    });
    // 调整立绘: a drag anywhere but on the toolbar moves the illustration
    window.addEventListener('mousedown', (e) => {
      if (!this.adjusting || e.button !== 0 || this.adj.el.contains(e.target) || this.btn.contains(e.target)) return;
      e.preventDefault();
      const st = this.s.state, x0 = e.clientX, y0 = e.clientY, ox = Number(st.illustX) || 0, oy = Number(st.illustY) || 0, H = innerHeight || 1;
      const clamp = (v) => Math.max(-1, Math.min(1, Math.round(v * 10000) / 10000));
      track((m) => this.s.set({ illustX: clamp(ox + (m.clientX - x0) / H), illustY: clamp(oy + (m.clientY - y0) / H) }, true),
        (u) => { if (u && u.type === 'mouseup' && typeof u.clientX === 'number') this.s.set({ illustX: clamp(ox + (u.clientX - x0) / H), illustY: clamp(oy + (u.clientY - y0) / H) }, true); this.s.save(); });
    }, true);
    this._dragScroll(this.body);
    // a drag that scrolled is not a click on what it ended over
    window.addEventListener('click', (e) => {
      if (performance.now() < this.suppressUntil && this.root.contains(e.target)) { e.stopPropagation(); e.preventDefault(); }
    }, true);
    settings.on((changed) => {
      if (changed.uiScale) this.fit();
      if (this.adjusting) this.adj.sync();
      if (!this.isOpen) return;
      if ((changed.favorites && this.tab === 'illust' && this.filter === 'fav') || (changed.dynIllust && this.tab === 'opt')) this.render(true);
      else this.sync();
    });
    window.addEventListener('resize', () => { this.fit(); this.rail.update(); });
    this.fit();
    this.revealBtn();
    // the 8 MB Chinese UI font: parsed ahead, before the first opening
    setTimeout(() => { try { document.fonts?.load('16px AkSans', '干员'); document.fonts?.load('16px AkHeavy', '干员'); document.fonts?.load('700 16px AkNove', 'A'); } catch { /* */ } }, 4000);
  }

  get isOpen() { return this.root.classList.contains('open'); }
  open() { if (this.adjusting) this.endAdjust(false); this.root.classList.add('open'); this.btn.classList.add('on'); this.btn.classList.remove('hid'); this.render(true); }
  close() { this._memo(); this.root.classList.remove('open'); this.btn.classList.remove('on'); this.revealBtn(); }
  toggle() { if (this.isOpen) this.close(); else this.open(); }

  /** 1 em = 16 px per 1080 px of window height × 面板大小 (proportional on every screen and DPI). */
  fit() {
    const k = Math.max(0.7, innerHeight / 1080) * (Number(this.s.state.uiScale) || 1);
    const px = `${Math.max(11, 16 * k).toFixed(2)}px`;
    this.root.style.fontSize = px;
    this.btn.style.fontSize = px;
    if (this.adj) this.adj.el.style.fontSize = px;
  }

  /** 调整立绘: the panel folds away for a toolbar at the top; a drag on the screen moves the illustration. */
  startAdjust() {
    this.close();
    this.adjusting = true;
    document.body.classList.add('akp-adjusting');
    this.adj.el.classList.add('on');
    this.adj.sync();
  }

  endAdjust(reopen = true) {
    this.adjusting = false;
    document.body.classList.remove('akp-adjusting');
    this.adj.el.classList.remove('on');
    this.s.save();
    if (reopen) { this.tab = 'opt'; this.open(); }
  }

  _adjustBar() {
    const v = el('span', { class: 'v' });
    const st = () => this.s.state;
    const scale = (d) => {
      const x = Math.max(0.5, Math.min(1.5, Math.round(((Number(st().illustScale) || 1) + d) * 100) / 100));
      this.s.set(st().scaleLink ? { illustScale: x, sceneScale: x } : { illustScale: x });
    };
    const move = (dx, dy) => this.s.set({ illustX: Math.round(((Number(st().illustX) || 0) + dx) * 1000) / 1000, illustY: Math.round(((Number(st().illustY) || 0) + dy) * 1000) / 1000 });
    const b = (label, fn, cls = '') => el('div', { class: 'b ' + cls, onclick: fn }, label);
    const S = 0.01;
    const bar = el('div', { id: 'akp-adj' },
      el('div', { class: 't' }, el('b', {}, '调整立绘'), el('span', {}, '按住画面拖动立绘')),
      el('div', { class: 'sep' }),
      el('div', { class: 'g' }, el('em', {}, '大小'), b('−', () => scale(-0.05)), v, b('+', () => scale(0.05))),
      el('div', { class: 'sep' }),
      el('div', { class: 'g' }, el('em', {}, '位置'), b('←', () => move(-S, 0)), b('↑', () => move(0, -S)), b('↓', () => move(0, S)), b('→', () => move(S, 0))),
      el('div', { class: 'sep' }),
      b('恢复默认', () => this.s.set({ illustX: 0, illustY: 0, illustScale: 1, sceneScale: 1 })),
      b('完成', () => this.endAdjust(), 'go'));
    bar.addEventListener('mousedown', (e) => e.stopPropagation());
    bar.addEventListener('dblclick', (e) => e.stopPropagation());
    return { el: bar, sync: () => { v.textContent = pct(Number(st().illustScale) || 1); } };
  }

  /** The back button: an operator's outfits → the operators; else close (the client's top-left back). */
  _back() {
    if (this.tab === 'illust' && this.view) {
      this.view = null; this.render();
      this.body.scrollTop = this.scrollMemo['illust:'] || 0; this.rail.update();
      return;
    }
    this.close();
  }

  _memoKey() { return `${this.tab}:${this.tab === 'illust' ? this.view || '' : ''}`; }
  _memo() { this.scrollMemo[this._memoKey()] = this.body.scrollTop; }

  /**
   * The scroll rail: ▲ / ▼ a page (85 % of the visible height), a click on the track puts the thumb's centre there,
   * the page number between. Everything on clicks.
   */
  _rail(box) {
    const up = el('div', { class: 'rb up', title: '上一页' });
    const dn = el('div', { class: 'rb dn', title: '下一页' });
    const th = el('div', { class: 'thumb' });
    const tr = el('div', { class: 'trk', title: '点击跳转' }, th);
    const pg = el('div', { class: 'page' });
    const r = { el: el('div', { class: 'rail' }, up, tr, pg, dn) };
    const max = () => Math.max(0, box.scrollHeight - box.clientHeight);
    const go = (top) => { box.scrollTop = Math.max(0, Math.min(max(), top)); r.update(); };
    up.addEventListener('click', () => go(box.scrollTop - box.clientHeight * 0.85));
    dn.addEventListener('click', () => go(box.scrollTop + box.clientHeight * 0.85));
    // a press on the track puts the thumb's centre there; then (and from a press on the thumb) the thumb follows the
    // pointer until the release
    tr.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault(); e.stopPropagation();
      const b = tr.getBoundingClientRect();
      const vis = box.clientHeight / Math.max(1, box.scrollHeight), thumbH = Math.max(b.height * vis, th.offsetHeight || 0);
      if (e.target !== th) go(((e.clientY - b.top - thumbH / 2) / Math.max(1, b.height - thumbH)) * max());
      const y0 = e.clientY, top0 = box.scrollTop, k = max() / Math.max(1, b.height - thumbH);
      track((m) => go(top0 + (m.clientY - y0) * k), () => { this.suppressUntil = performance.now() + 300; });
    });
    r.go = go;
    r.update = () => {
      const m = max();
      r.el.classList.toggle('off', m < 2);
      if (m < 2) return;
      const vis = box.clientHeight / box.scrollHeight;
      th.style.height = `${vis * 100}%`;
      th.style.top = `${(box.scrollTop / m) * (1 - vis) * 100}%`;
      up.classList.toggle('dis', box.scrollTop <= 1);
      dn.classList.toggle('dis', box.scrollTop >= m - 1);
      const page = box.clientHeight * 0.85;
      const pages = Math.max(1, Math.ceil(m / page - 0.01) + 1);
      pg.textContent = `${Math.min(pages, Math.round(box.scrollTop / page) + 1)}/${pages}`;
    };
    box.addEventListener('scroll', () => r.update(), { passive: true });
    if (globalThis.ResizeObserver) new ResizeObserver(() => r.update()).observe(box);
    return r;
  }

  /** Lists scroll by dragging too where the browser gets a held button (a press, then > 6 px); the click that ends
   * such a drag is dropped. */
  _dragScroll(box) {
    box.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || e.target.closest('input')) return;
      // as the rail does: no native selection / drag-and-drop gesture may take the moves that follow (the embedded
      // browser of Wallpaper Engine would keep them from the page); a click still follows the press
      e.preventDefault();
      const d = { y: e.clientY, top: box.scrollTop, moved: false };
      track((m) => {
        const dy = m.clientY - d.y;
        if (!d.moved && Math.abs(dy) > 6) { d.moved = true; box.classList.add('drag'); }
        if (d.moved) { box.scrollTop = d.top - dy; this.rail.update(); }
      }, () => { if (d.moved) this.suppressUntil = performance.now() + 300; box.classList.remove('drag'); });
    });
  }

  /** Rebuild the open tab (keep: the scroll position stays). */
  render(keep = false) {
    if (!this.isOpen) return;
    const top = keep ? this.body.scrollTop : 0;
    this.binds = [];
    this.body.replaceChildren();
    for (const b of this.tabsEl.children) b.classList.toggle('on', b.dataset.t === this.tab);
    if (this.tab === 'illust') this._illust();
    else if (this.tab === 'bg') this._bg();
    else if (this.tab === 'music') this._music();
    else this._opt();
    this.body.scrollTop = top;
    this.sync();
    this.rail.update();
  }

  /** Selection marks and the 「当前」 strip from the settings, without rebuilding. */
  sync() {
    if (!this.isOpen) return;
    const st = this.s.state;
    for (const f of this.binds) f(st);
    this._now(st);
  }

  bind(fn) { this.binds.push(fn); }

  // ---- 当前
  _sel(st = this.s.state) {
    const sel = st.illust;
    const found = sel && this.illById.get(sel.id);
    if (found) return { ...found, mode: sel.mode === 'dynamic' && found.il.dynamic && st.dynIllust !== false ? 'dynamic' : found.il.static ? 'static' : 'dynamic' };
    const op = this.c.operators?.[0];
    const il = op?.illusts?.[0];
    return il ? { op: this.illById.get(il.id).op, il, mode: il.static ? 'static' : 'dynamic' } : null;
  }

  _now(st) {
    const cur = this._sel(st);
    const s = this.status() || {};
    const bg = (this.c.backgrounds || []).find((b) => b.id === s.bg);
    const tr = s.music ? this.trackOf(s.music) : null;
    const bgName = st.bg === 'random' ? `随机 · ${bg?.name || ''}` : st.bg === 'cycle' ? `轮换 · ${bg?.name || ''}` : bg?.name || '—';
    const mu = st.musicMode === 'off' ? '关闭' : tr ? (tr.name || '').trim() || tr.id : '—';
    const brand = cur?.il.brand && cur.il.brand !== '默认服装' ? ` · ${cur.il.brand}` : '';
    this.nowEl.replaceChildren(...[
      cur && (cur.il.avatar || cur.op.avatar) ? el('img', { class: 'av', src: assetUrl(cur.il.avatar || cur.op.avatar), alt: '' }) : el('div', { class: 'av' }),
      el('div', { class: 't' }, el('i', {}, 'CURRENT ASSISTANT'), el('b', {}, cur?.op.name || '—'), el('span', {}, `${cur?.il.label || ''}${brand}`)),
      cur ? el('span', { class: 'tag' + (cur.mode === 'dynamic' ? ' d' : '') }, cur.mode === 'dynamic' ? '动态' : '静态') : null,
      el('div', { class: 'm' }, el('div', {}, el('em', {}, 'BG'), bgName), el('div', {}, el('em', {}, 'BGM'), mu)),
    ].filter(Boolean));
  }

  _goCurrent() {
    const cur = this._sel();
    if (!cur) return;
    this._memo();
    this.tab = 'illust'; this.filter = 'all'; this.view = cur.op.charId;
    this.render();
  }

  // ---- favourites
  _isFav(id, mode) { return this.s.state.favorites.some((f) => f.id === id && f.mode === mode); }
  _fav(id, mode) {
    const f = this.s.state.favorites.slice();
    const i = f.findIndex((x) => x.id === id && x.mode === mode);
    if (i >= 0) f.splice(i, 1); else f.push({ id, mode });
    this.s.set({ favorites: f });
  }
  /** The mode a pick of this outfit shows: the shown one when it is the current outfit, else dynamic when it has one
   * and 动态立绘 is on (the client's home page), else static. */
  _modeFor(il, st = this.s.state) {
    const cur = st.illust;
    if (cur?.id === il.id && il[cur.mode]) return cur.mode;
    return il.dynamic && st.dynIllust !== false ? 'dynamic' : il.static ? 'static' : 'dynamic';
  }

  // ---- 助理立绘
  _illust() {
    const op = this.view && this.ops.find((o) => o.charId === this.view);
    if (op) { this._outfits(op); return; }
    this.view = null;
    const st = this.s.state;
    // a display, not an <input>: focusing a text field in Wallpaper Engine's browser stalls the desktop for seconds
    // (the system's touch keyboard / IME); the on-screen keyboard types into it
    const q = el('div', { class: 'search' + (this.kbOpen ? ' kbon' : ''), title: '搜索' });
    q.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); if (!this.kbOpen) this._kb(true); });
    this.searchEl = q;
    this._paintSearch();
    const chip = (k, label) => el('div', { class: `chip${this.filter === k ? ' on' : ''}`, onclick: () => { this.filter = this.filter === k && k !== 'all' ? 'all' : k; this.render(); } }, label);
    const nFav = st.favorites.length;
    const kbt = el('div', { class: 'chip kbt' + (this.kbOpen ? ' on' : ''), title: '屏幕键盘', onclick: () => this._kb(!this.kbOpen) }, '⌨');
    this.kbtEl = kbt;
    const bar = el('div', { class: 'bar' }, q, kbt, chip('all', '全部'), chip('dyn', '动态立绘'), chip('fav', ['★ 收藏', nFav ? el('small', {}, nFav) : null]));
    this.body.append(bar);
    this.kbEl = this._keyboard();
    this.kbEl.style.display = this.kbOpen ? '' : 'none';
    this.body.append(this.kbEl);
    if (this.filter === 'fav') { this._favs(); return; }
    const icons = this.c.professionIcons || {};
    const profs = el('div', { class: 'profs' });
    for (const [p, name] of PROFS) {
      profs.append(el('div', { class: 'prof' + (this.prof === p ? ' on' : ''), title: name, onclick: () => { this.prof = this.prof === p ? null : p; this.letter = null; this.render(); } },
        icons[p] ? el('img', { src: assetUrl(icons[p]), alt: name, draggable: 'false' }) : name));
    }
    this.body.append(profs);
    this.lettersEl = el('div', { class: 'letters', style: this.kbOpen ? { display: 'none' } : null });
    this.countEl = el('div', { class: 'count' });
    this.gridEl = el('div', { class: 'ops' });
    this.body.append(this.lettersEl, this.countEl, this.gridEl);
    this._fillList();
  }

  /** The operator list for the query / filters (letters, count, cards): refreshed alone as the query changes. */
  _fillList() {
    const icons = this.c.professionIcons || {};
    const qs = this.query.trim().toLowerCase();
    const src = this.sort === 'name' ? this.byName : this.byRarity;
    let base = src.filter((o) => (this.filter !== 'dyn' || o.nDyn) && (!this.prof || o.profession === this.prof) && (!qs || qs.split(/\s+/).every((w) => o.key.includes(w))));
    if (qs) {
      // the best matches first: the name or its initials starting with the query, then the English name, then the rest
      const w = qs.split(/\s+/)[0], rank = (o) => ((o.name || '').toLowerCase().startsWith(w) || o.ini.toLowerCase().startsWith(w) ? 0
        : (o.appellation || '').toLowerCase().replace(/[^a-z0-9]/g, '').startsWith(w) ? 1 : 2);
      base = base.map((o, i) => [rank(o), i, o]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]);
    }
    const present = new Set(base.map((o) => o.letter));
    const letters = this.lettersEl;
    letters.replaceChildren();
    for (const L of 'ABCDEFGHJKLMNOPQRSTWXYZ') {
      letters.append(el('div', { class: 'letter' + (this.letter === L ? ' on' : '') + (present.has(L) ? '' : ' off'), onclick: () => { this.letter = this.letter === L ? null : L; this.render(); } }, L));
    }
    const list = this.letter ? base.filter((o) => o.letter === this.letter) : base;
    const what = `${list.length} 名干员${this.filter === 'dyn' ? ' · 有动态立绘' : ''}${this.prof ? ' · ' + PROFS.find((p) => p[0] === this.prof)[1] : ''}${this.letter ? ' · ' + this.letter : ''}`;
    this.countEl.replaceChildren(el('span', {}, what), el('span', { class: 'ln' }),
      el('div', { class: 'chip sort', title: '排序', onclick: () => { this.sort = this.sort === 'rarity' ? 'name' : 'rarity'; this.render(); } }, this.sort === 'rarity' ? '排序：稀有度' : '排序：名称'));
    const grid = this.gridEl;
    grid.replaceChildren();
    this.binds = this.binds.filter((f) => !f.grid);
    if (!list.length) { grid.append(el('div', { class: 'empty', style: { 'grid-column': '1 / -1' } }, '没有符合条件的干员')); return; }
    for (const o of list) {
      const def = (o.illusts || []).find((i) => i.portrait) || null;
      const tile = el('div', { class: 'opc', title: `${o.name}${o.appellation ? ' · ' + o.appellation : ''}（${(o.illusts || []).length} 套服装）`, style: { '--rc': RARITY[o.rarity] || '#888' }, onclick: () => { this._memo(); this.view = o.charId; this.render(); } },
        def ? thumb(def.portrait, '', 'pt') : el('div', { class: 'ph' }, o.letter),
        icons[o.profession] ? el('div', { class: 'pf' }, el('img', { src: assetUrl(icons[o.profession]), alt: '' })) : null,
        o.nDyn ? el('span', { class: 'dyb' }, '动态') : null,
        el('div', { class: 'nb' }, el('div', { class: 'st' }, stars(o.rarity)), el('div', { class: 'nm' }, o.name)),
        el('span', { class: 'cur' }, '当前'));
      const f = () => tile.classList.toggle('sel', this._sel()?.op.charId === o.charId);
      f.grid = true; f(); this.bind(f);
      grid.append(tile);
    }
  }

  _paintSearch() {
    if (!this.searchEl) return;
    const q = this.query;
    this.searchEl.classList.toggle('kbon', this.kbOpen);
    // replaceChildren would write a null as the text "null": only nodes
    this.searchEl.replaceChildren(...[q ? el('span', {}, q) : el('span', { class: 'qp' }, '点这里搜索：拼音首字母 / 英文名，如 zxskd、skadi'), this.kbOpen ? el('i', { class: 'caret' }) : null].filter(Boolean));
  }

  /** Type into the search: only the list is rebuilt. */
  _type(f) {
    this.query = f(this.query);
    this.letter = null;
    if (this.tab !== 'illust' || this.view || this.filter === 'fav' || !this.gridEl) { this.render(true); return; }
    this._paintSearch();
    this.body.scrollTop = 0;
    this._fillList();
    this.rail.update();
  }

  /** Show / fold the on-screen keyboard (no rebuild). */
  _kb(open) {
    this.kbOpen = open;
    if (!this.kbEl) { this.render(true); return; }
    this.kbEl.style.display = open ? '' : 'none';
    if (this.lettersEl) this.lettersEl.style.display = open ? 'none' : '';
    this.kbtEl?.classList.toggle('on', open);
    this._paintSearch();
    this.rail.update();
  }

  /** The on-screen keyboard: letters append to the search, ⌫, 清空, 收起. */
  _keyboard() {
    const kb = el('div', { class: 'kb' });
    const type = (f) => () => this._type(f);
    KEYS.forEach((row, r) => {
      if (r === 1) kb.append(el('div', { class: 'sp' }));
      if (r === 2) kb.append(el('div', { class: 'sp' }), el('div', { class: 'sp' }), el('div', { class: 'sp' }));
      for (const ch of row) kb.append(el('div', { onclick: type((q) => q + ch.toLowerCase()) }, ch));
      if (r === 1) kb.append(el('div', { class: 'sp' }));
      if (r === 2) kb.append(el('div', { class: 'w3', title: '删除', onclick: type((q) => q.slice(0, -1)) }, '⌫'));
    });
    kb.append(el('div', { class: 'w4', onclick: type((q) => (q && !q.endsWith(' ') ? q + ' ' : q)) }, '空格'),
      el('div', { class: 'w4', onclick: type(() => '') }, '清空'),
      el('div', { class: 'sp' }), el('div', { class: 'sp' }), el('div', { class: 'sp' }), el('div', { class: 'sp' }),
      el('div', { class: 'w4 ok', onclick: () => this._kb(false) }, '收起键盘'));
    return kb;
  }

  _outfits(op) {
    const icons = this.c.professionIcons || {};
    const prof = PROFS.find((p) => p[0] === op.profession);
    this.body.append(el('div', { class: 'dhd' },
      icons[op.profession] ? el('div', { class: 'pfi', title: prof?.[1] || '' }, el('img', { src: assetUrl(icons[op.profession]), alt: '' })) : null,
      el('div', { class: 't' }, el('b', {}, op.name), el('span', { class: 'st' }, stars(op.rarity)),
        el('i', {}, `${(op.appellation || op.charId).toUpperCase()} · ${(op.illusts || []).length} 套服装${op.nDyn ? ` · ${op.nDyn} 套动态` : ''}`))));
    const grid = el('div', { class: 'cards' });
    for (const il of op.illusts || []) grid.append(this._card(op, il));
    this.body.append(grid);
  }

  _card(op, il) {
    const pick = (mode) => this.s.set({ illust: { id: il.id, mode } });
    const fav = el('div', { class: 'fav', title: '收藏（立绘轮换用）：收藏的是选中的静态 / 动态', onclick: (e) => { e.stopPropagation(); this._fav(il.id, this._modeFor(il)); } }, '★');
    const pic = el('div', { class: 'pic', onclick: () => pick(this._modeFor(il)) },
      thumb(il.portrait || il.avatar, ''), el('div', { class: 'cap' }, el('b', {}, il.label || il.id), el('span', {}, il.brand || '')), el('span', { class: 'cur' }, '当前'), fav);
    const segS = el('div', { class: 's' + (il.static ? '' : ' no'), onclick: () => pick('static') }, '静态');
    const segD = el('div', { class: 'd' + (il.dynamic ? '' : ' no'), title: il.dynamic ? '' : '这套服装没有动态立绘', onclick: () => pick('dynamic') }, '动态');
    const card = el('div', { class: 'card' }, pic, el('div', { class: 'seg' }, segS, segD));
    this.bind((st) => {
      const cur = this._sel(st);
      const on = cur?.il.id === il.id;
      card.classList.toggle('sel', on);
      segS.classList.toggle('on', on && cur.mode === 'static');
      segD.classList.toggle('on', on && cur.mode === 'dynamic');
      fav.classList.toggle('on', this._isFav(il.id, this._modeFor(il, st)));
    });
    return card;
  }

  _favs() {
    const favs = this.s.state.favorites || [];
    const st = this.s.state;
    this.body.append(el('div', { class: 'count' }, el('span', {}, favs.length ? `${favs.length} 个收藏 · ${st.rotateMin > 0 ? `每 ${st.rotateMin} 分钟轮换` : '立绘轮换未开（「设置」里设间隔）'}` : ''), el('span', { class: 'ln' })));
    if (!favs.length) { this.body.append(el('div', { class: 'empty' }, '还没有收藏：在干员的服装卡片右上角点 ★')); return; }
    const grid = el('div', { class: 'cards' });
    for (const f of favs) {
      const found = this.illById.get(f.id);
      if (!found) continue;
      const { op, il } = found;
      const card = el('div', { class: 'card' },
        el('div', { class: 'pic', onclick: () => this.s.set({ illust: { id: f.id, mode: f.mode } }) },
          thumb(il.portrait || il.avatar, ''), el('div', { class: 'cap' }, el('b', {}, op.name), el('span', {}, il.label || '')),
          el('span', { class: 'cur' }, '当前'), el('span', { class: 'mode' + (f.mode === 'dynamic' ? ' d' : '') }, f.mode === 'dynamic' ? '动态' : '静态'),
          el('div', { class: 'fav on', title: '移出收藏', onclick: (e) => { e.stopPropagation(); this._fav(f.id, f.mode); } }, '★')));
      this.bind((s) => { const c = this._sel(s); card.classList.toggle('sel', !!c && c.il.id === f.id && c.mode === f.mode); });
      grid.append(card);
    }
    this.body.append(grid);
  }

  // ---- 大厅背景
  _bg() {
    const st = this.s.state;
    const modes = el('div', { class: 'modes' });
    for (const [id, name, sub] of [['random', '随机', '每次启动随机一张'], ['cycle', '按时间轮换', `每 ${st.bgCycleMin} 分钟换一张（「设置」里改间隔）`]]) {
      const m = el('div', { class: 'mcard', onclick: () => this.s.set({ bg: id }) }, el('b', {}, name), el('span', {}, sub));
      this.bind((s) => m.classList.toggle('on', s.bg === id));
      modes.append(m);
    }
    this.body.append(modes, el('div', { class: 'count' }, el('span', {}, `${(this.c.backgrounds || []).length} 个背景`), el('span', { class: 'ln' })));
    const grid = el('div', { class: 'bgs' });
    for (const b of this.c.backgrounds || []) {
      const f = b.forms?.[0];
      const tr = f?.music ? this.trackOf(f.music) : null;
      const card = el('div', { class: 'bgc', onclick: () => this.s.set({ bg: b.id }) },
        el('div', { class: 'pic' }, thumb(f?.thumb || f?.preview, ''), el('span', { class: 'live' }, '当前')),
        el('div', { class: 'nb' }, el('b', {}, b.name || b.id), el('i', {}, (b.id || '').replace(/^bg_/, '').toUpperCase())),
        el('div', { class: 'ds' }, b.desc || ''),
        el('div', { class: 'mu' }, tr ? `♪ ${(tr.name || '').trim() || tr.id}` : ''));
      this.bind((s) => {
        card.classList.toggle('sel', s.bg === b.id);
        card.classList.toggle('live', s.bg !== b.id && (s.bg === 'random' || s.bg === 'cycle') && this.status()?.bg === b.id);
      });
      grid.append(card);
    }
    this.body.append(grid);
  }

  // ---- 背景音乐
  /**
   * A slider of our own (a native range input drags only on moves that carry the held button, which Wallpaper
   * Engine's do not): a press puts the value there, then it follows the pointer until the release. r.value, r.set(v)
   * (from the settings; ignored while dragging), onInput while it moves, onChange at the release.
   */
  _range(min, max, step, value, onInput, onChange) {
    const fill = el('div', { class: 'fl' }), knob = el('div', { class: 'kn' });
    const r = el('div', { class: 'sl' }, el('div', { class: 'tk' }, fill), knob);
    const snap = (v) => Math.round((Math.min(max, Math.max(min, Math.round((v - min) / step) * step + min))) * 1e6) / 1e6;
    r.paint = () => { const f = ((r.value - min) / (max - min)) * 100; fill.style.width = `${f}%`; knob.style.left = `${f}%`; };
    r.set = (v) => { if (r.dragging) return; r.value = snap(Number(v)); r.paint(); };
    const at = (x) => { const b = r.getBoundingClientRect(); return min + (max - min) * Math.min(1, Math.max(0, (x - b.left) / Math.max(1, b.width))); };
    const put = (x) => { const v = snap(at(x)); if (v !== r.value) { r.value = v; r.paint(); onInput?.(v); } };
    r.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault(); e.stopPropagation();
      r.dragging = true; r.classList.add('drag');
      put(e.clientX);
      track((m) => put(m.clientX), () => { r.dragging = false; r.classList.remove('drag'); onChange?.(r.value); this.suppressUntil = performance.now() + 300; });
    });
    r.value = snap(Number(value)); r.dragging = false;
    r.paint();
    return r;
  }

  /** − / + buttons (a click each: the slider's drag may not reach the page). */
  _steps(get, set, d, min, max) {
    const f = (s) => () => set(Math.max(min, Math.min(max, Math.round((get() + s * d) * 1000) / 1000)));
    return el('div', { class: 'steps' }, el('div', { onclick: f(-1) }, '−'), el('div', { onclick: f(1) }, '+'));
  }

  _music() {
    const st = this.s.state;
    const val = el('span', { class: 'val' }, `${Math.round(st.volume * 100)}`);
    const vol = this._range(0, 100, 1, Math.round(st.volume * 100), (v) => { val.textContent = `${v}`; this.s.set({ volume: v / 100 }); });
    this.bind((s) => { const v = Math.round(s.volume * 100); vol.set(v); if (!vol.dragging) val.textContent = `${v}`; });
    this.body.append(el('div', { class: 'vol' }, el('b', {}, '音量'), vol, val, this._steps(() => this.s.state.volume, (v) => this.s.set({ volume: v }), 0.05, 0, 1)));
    const modes = el('div', { class: 'modes' });
    for (const [mode, name, sub] of [['follow', '跟随背景', '和游戏一样，每个背景有自己的曲子'], ['off', '关闭', '不放音乐']]) {
      const m = el('div', { class: 'mcard', onclick: () => this.s.set({ musicMode: mode }) }, el('b', {}, name), el('span', {}, sub));
      this.bind((s) => m.classList.toggle('on', s.musicMode === mode));
      modes.append(m);
    }
    this.body.append(modes, el('h5', {}, 'TRACKS', el('em', {}, '指定曲目')));
    const usedBy = new Map();
    for (const b of this.c.backgrounds || []) for (const f of b.forms || []) {
      const t = f.music && this.trackOf(f.music);
      if (t) { const a = usedBy.get(t.id) || []; if (!a.includes(b.name)) a.push(b.name); usedBy.set(t.id, a); }
    }
    this.tracks.forEach((t, i) => {
      const row = el('div', { class: 'tr', onclick: () => this.s.set({ musicMode: 'pick', music: t.id }) },
        el('span', { class: 'no' }, String(i + 1).padStart(2, '0')),
        el('div', { class: 'nm' }, el('b', {}, (t.name || '').trim() || t.id), el('span', {}, usedBy.has(t.id) ? `大厅背景：${usedBy.get(t.id).join('、')}` : t.id)),
        el('span', { class: 'eq' }, el('i'), el('i'), el('i')));
      this.bind((s) => {
        const playing = s.musicMode !== 'off' && this.trackOf(this.status()?.music)?.id === t.id;
        row.classList.toggle('sel', s.musicMode === 'pick' && this.trackOf(s.music)?.id === t.id);
        row.classList.toggle('play', !!playing);
      });
      this.body.append(row);
    });
  }

  // ---- 设置
  _opt() {
    const st = this.s.state;
    const row = (title, sub, ...ctl) => el('div', { class: 'orow' }, el('div', { class: 'lb' }, el('b', {}, title), sub ? el('span', {}, sub) : null), ...ctl);
    // the client's two-choice toggles: ON / OFF
    const tog = (k, title, sub, set = null) => {
      const on = el('div', { class: 'y', onclick: () => (set ? set(true) : this.s.set({ [k]: true })) }, 'ON');
      const off = el('div', { onclick: () => (set ? set(false) : this.s.set({ [k]: false })) }, 'OFF');
      this.bind((x) => { on.classList.toggle('on', !!x[k]); off.classList.toggle('on', !x[k]); });
      return row(title, sub, el('div', { class: 'tg' }, on, off));
    };
    // a slider (dragged where the browser gets it) with − / + buttons (clicks)
    const slider = (k, title, sub, min, max, step, fmt, { live = true, scale = 1, set = null, btn = step } = {}) => {
      const v = el('span', { class: 'val' }, fmt(st[k]));
      const put = (x) => (set ? set(x) : this.s.set({ [k]: x }));
      const r = this._range(min, max, step, st[k] * scale, (x) => { v.textContent = fmt(x / scale); if (live) put(x / scale); }, live ? null : (x) => put(x / scale));
      this.bind((s) => { r.set(s[k] * scale); if (!r.dragging) v.textContent = fmt(s[k]); });
      return row(title, sub, r, v, this._steps(() => Number(this.s.state[k]) || 0, put, btn / scale, min / scale, max / scale));
    };
    // 立绘大小 / 立绘背景大小 (联动: one moves both)
    const setScale = (k) => (x) => {
      const v = Math.round(x * 100) / 100;
      this.s.set(this.s.state.scaleLink ? { illustScale: v, sceneScale: v } : { [k]: v });
    };
    const reset = el('div', { class: 'rst', onclick: () => this.s.set({ illustScale: 1, sceneScale: 1 }) }, '恢复默认');
    // 立绘位置: the offset shown follows the settings (恢复位置, the toolbar)
    const posRow = row('立绘位置', ' ',
      el('div', { class: 'pos' }, el('div', { class: 'go', onclick: () => this.startAdjust() }, '拖动调整'), el('div', { onclick: () => this.s.set({ illustX: 0, illustY: 0 }) }, '恢复位置')));
    const posSub = posRow.querySelector('.lb span');
    this.bind((x) => {
      const dx = Math.round((Number(x.illustX) || 0) * 100), dy = Math.round((Number(x.illustY) || 0) * 100);
      posSub.textContent = dx || dy ? `已偏移：水平 ${dx > 0 ? '右' : '左'} ${Math.abs(dx)}%，垂直 ${dy > 0 ? '下' : '上'} ${Math.abs(dy)}%（按屏幕高度）` : '默认位置（游戏里的位置）';
    });
    this.body.append(
      el('h5', {}, 'ASSISTANT', el('em', {}, '助理立绘')),
      slider('illustScale', '立绘大小', '以屏幕底边为基准缩放；100% = 游戏', 50, 150, 1, pct, { scale: 100, set: setScale('illustScale'), btn: 5 }),
      slider('sceneScale', '立绘背景大小', '动态立绘自带的场景背景；没有场景的立绘不受影响', 50, 150, 1, pct, { scale: 100, set: setScale('sceneScale'), btn: 5 }),
      tog('scaleLink', '联动调整', 'ON：两个大小一起变', (on) => this.s.set(on ? { scaleLink: true, sceneScale: this.s.state.illustScale } : { scaleLink: false })),
      posRow,
      row('恢复游戏默认大小', '两个大小都回到 100%', reset),
      tog('dynIllust', '动态立绘', 'OFF：所有服装都显示静态立绘（游戏设置「动态立绘：关闭」）'),
      tog('onlyChar', '只显示人物', '不显示动态立绘自带的场景背景'),
      el('h5', {}, 'CAMERA', el('em', {}, '镜头')),
      tog('parallax', '镜头视差', '鼠标移动时镜头轻微晃动'),
      slider('parallaxStrength', '视差强度', '1.0 = 游戏里的幅度', 0, 5, 0.1, (x) => `${Number(x).toFixed(1)}`),
      el('h5', {}, 'ROTATION', el('em', {}, '轮换')),
      slider('rotateMin', '立绘轮换间隔（分钟）', '在收藏里轮换；0 = 不轮换', 0, 240, 1, (x) => (x > 0 ? `${x}` : 'OFF'), { btn: 5 }),
      slider('bgCycleMin', '背景轮换间隔（分钟）', '大厅背景选「按时间轮换」时生效', 1, 240, 1, (x) => `${x}`, { btn: 5 }),
      el('h5', {}, 'INTERFACE', el('em', {}, '界面')),
      slider('uiScale', '面板大小', '拖动时松开鼠标后生效', 50, 200, 5, pct, { live: false, scale: 100 }),
      tog('showFps', '显示帧率', '左上角显示 FPS、帧间隔、CPU 耗时、每帧绘制调用（测试用）'),
      tog('inputDebug', '鼠标输入诊断', '左上角显示壁纸收到的鼠标事件（排查点击问题用）'),
      el('div', { class: 'info' }, `客户端资源 ${this.c.client?.version || ''}`, el('br'), `干员 ${this.ops.length} · 服装 ${this.illById.size} · 背景 ${(this.c.backgrounds || []).length} · 曲目 ${this.tracks.length}`),
    );
  }
}
