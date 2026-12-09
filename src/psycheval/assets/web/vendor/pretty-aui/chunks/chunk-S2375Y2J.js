var r={schedule(e){if(typeof requestAnimationFrame=="function"){let n=requestAnimationFrame(()=>e());return()=>cancelAnimationFrame(n)}let t=!1;return queueMicrotask(()=>{t||e()}),()=>{t=!0}}};export{r as a};
//# sourceMappingURL=chunk-S2375Y2J.js.map
