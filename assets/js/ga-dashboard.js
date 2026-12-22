var T=/\b(?:https?|wss?|blob|file):\/\/[^\s"'<>()`]+/gi,k=/(^|[\s"'(=`])(\/[A-Za-z0-9._~%!$&*+,;@\/-]*)([?#][^\s"'<>()`]*)/g,m=/(:\d+(?::\d+)?)$/;function R(e){return/^\d{6,}$/.test(e)?!0:e.length<8?!1:!!(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(e)||/^(0x)?[0-9a-f]{12,}$/i.test(e)||/^[A-Za-z0-9_-]{16,}$/.test(e)&&/\d/.test(e)&&/[A-Za-z]/.test(e)||/^GA-[A-Z0-9-]{6,}$/.test(e)&&/\d/.test(e))}function u(e){return e.split("/").map(t=>{let r=t.match(/^(.*?)(\.[a-z0-9]{1,5})?$/i),n=r?r[1]:t;return R(n)?":id"+(r?.[2]&&!/^\.\d/.test(r[2])?r[2]:""):t}).join("/")}function A(e){let t=e.search(/[?#]/),r=t<0?e:e.slice(0,t),n=t<0?"":e.slice(t),o=t<0?"":n.match(m)?.[1]??"",a=r.match(/^([a-z]+:\/\/[^/]*)(\/.*)?$/i);if(!a)return r+o;let c=a[2]??"",s=c.match(m),d=s?c.slice(0,-s[1].length):c;return a[1]+u(d)+(s?s[1]:"")+o}function p(e){return e&&e.replace(T,t=>A(t)).replace(k,(t,r,n,o)=>r+u(n)+(o.match(m)?.[1]??""))}function b(e,t){try{let r=new URL(e,t);return r.origin+u(r.pathname)}catch{return u(e.split("?")[0].split("#")[0])}}function v(e,t=8){if(!e)return[];let r=[];for(let n of e.split(`
`)){let o=/\(?((?:[a-z]+:\/\/)?[^\s()]*?):(\d+):(\d+)\)?\s*$/.exec(n.trim());if(!o||!/^\s*at\s|@/.test(n))continue;let a=o[1].replace(/^.*\//,"").replace(/[?#].*$/,"");if(r.push(`${a}:${o[2]}:${o[3]}`),r.length>=t)break}return r}function E(e){return typeof e=="string"&&/^[A-Za-z]{1,40}$/.test(e)?e:"Error"}var B=/^(?:[A-Za-z0-9_-]{1,60}\.m?js)?:\d{1,6}:\d{1,7}$/;function y(e,t=8){return Array.isArray(e)?e.filter(r=>typeof r=="string"&&B.test(r)).slice(0,t):[]}function $(e){if(typeof e!="string")return"other";let t=e.replace(/[?#].*$/,"").split("/").find(Boolean)??"home";return/^[a-z][a-z-]{0,23}$/.test(t)?t:"other"}var g=new Set,P=10,w=!1,f=null;function C(e){w||(w=!0,f=e,window.addEventListener("error",t=>{let r=t.error&&t.error.message||t.message||"unknown_error",n=t.error&&t.error.stack||`at ${t.filename??""}:${t.lineno??0}:${t.colno??0}`;j(r,n,t.error?.name)}),window.addEventListener("unhandledrejection",t=>{let r=t.reason,n=r instanceof Error?r.message:typeof r=="string"?r:"unhandled_rejection",o=r instanceof Error?r.stack??"":"";j(n,o,r instanceof Error?r.name:"UnhandledRejection")}))}function _(e){return b(e,location.origin).slice(0,200)}async function j(e,t,r){if(!f||g.size>=P)return;let n=f,o=n.surface==="consumer"?{name:E(r),frames:y(v(String(t))),page:$(n.page)}:{message:p(String(e)).slice(0,500),stack:p(String(t)).slice(0,4e3),page:p(n.page),url:_(location.href),ts:Date.now()},a=`${e}::${t.slice(0,80)}`;if(!g.has(a)){g.add(a);try{await fetch(`${n.apiBase}/v1/internal/client-error`,{method:"POST",credentials:"include",headers:{"Content-Type":"application/json"},body:JSON.stringify(o),keepalive:!0})}catch{}}}var x=e=>encodeURIComponent(String(e));var S=e=>`/p/?id=${x(e)}`,L=e=>`/studio/?project=${x(e)}`;var H={draft:"Draft",published:"Published",minted:"Minted",archived:"Archived"};function U(e){return`<span class="${`ga-badge ga-badge-${e}`}">${H[e]||e}</span>`}function i(e){return e.replace(/[&<>"']/g,t=>{switch(t){case"&":return"&amp;";case"<":return"&lt;";case">":return"&gt;";case'"':return"&quot;";default:return"&#39;"}})}function q(e){let t=e.status==="archived",r=e.repo_url?`<a href="${i(e.repo_url)}" target="_blank" rel="noopener" class="ga-card-link">View repo \u2192</a>`:"",n=t?"":`<a href="${i(L(e.id))}" class="ga-card-link" data-open-studio>Open in Studio</a>`,o=`<a href="${i(S(e.id))}" class="ga-card-link">View page</a>`,a=t?"":`<button class="btn btn-link p-0 text-danger ga-archive-btn" data-project-id="${e.id}">Archive</button>`;return`
    <article class="ga-project-card" data-project-id="${e.id}">
      <header>
        <h3 class="h5 mb-1">${i(e.title)}</h3>
        <p class="small text-muted mb-2">${i(e.engine)} \xB7 ${i(e.license)}</p>
      </header>
      <p class="small mb-3">${i(e.description||"No description yet.")}</p>
      <footer class="d-flex justify-content-between align-items-center">
        <div>${U(e.status)}</div>
        <div class="d-flex gap-3 align-items-center">
          ${n}
          ${o}
          ${r}
          ${a}
        </div>
      </footer>
    </article>
  `}function I(){return`
    <div class="ga-empty p-6 text-center">
      <h3 class="h5 mb-2">No projects yet.</h3>
      <p class="small text-muted mb-0">Click "New project" to create your first generative-art repo.</p>
    </div>
  `}function N(){return`
    <div class="modal fade" id="ga-new-project-modal" tabindex="-1" aria-hidden="true">
      <div class="modal-dialog modal-dialog-centered">
        <div class="modal-content rounded-0">
          <div class="modal-header">
            <h5 class="modal-title">New project</h5>
            <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Close"></button>
          </div>
          <form id="ga-new-project-form">
            <div class="modal-body">
              <div id="ga-new-project-error" class="alert alert-danger d-none small" role="alert"></div>
              <div class="mb-3">
                <label for="ga-np-title" class="form-label small">Title</label>
                <input type="text" required maxlength="80" class="form-control rounded-0" id="ga-np-title" />
              </div>
              <div class="mb-3">
                <label for="ga-np-description" class="form-label small">Short description</label>
                <textarea class="form-control rounded-0" id="ga-np-description" maxlength="500" rows="3"></textarea>
              </div>
              <div class="row">
                <div class="col-6 mb-3">
                  <label for="ga-np-engine" class="form-label small">Engine</label>
                  <select class="form-select rounded-0" id="ga-np-engine">
                    <option value="p5" selected>p5.js</option>
                    <option value="three">three.js</option>
                    <option value="shader">GLSL shader</option>
                    <option value="canvas">canvas / vanilla</option>
                  </select>
                </div>
                <div class="col-6 mb-3">
                  <label for="ga-np-license" class="form-label small">License</label>
                  <select class="form-select rounded-0" id="ga-np-license">
                    <option value="CC-BY-NC-4.0" selected>CC BY-NC 4.0</option>
                    <option value="CC-BY-4.0">CC BY 4.0</option>
                    <option value="MIT">MIT</option>
                    <option value="ARR">All rights reserved</option>
                  </select>
                </div>
              </div>
            </div>
            <div class="modal-footer">
              <button type="button" class="btn btn-link" data-bs-dismiss="modal">Cancel</button>
              <button type="submit" class="btn btn-accent rounded-0">Create</button>
            </div>
          </form>
        </div>
      </div>
    </div>
  `}async function l(e,t){let r=await fetch(e,{credentials:"include",...t});if(!r.ok){let n="";try{n=JSON.stringify(await r.json())}catch{}throw new Error(`${r.status}: ${n||r.statusText}`)}return await r.json()}async function h(e){let t=e.rootEl.querySelector("#ga-project-list");if(t){t.innerHTML='<div class="text-center p-4 text-muted">Loading\u2026</div>';try{let{projects:r}=await l(`${e.apiBase}/v1/projects/mine`);r.length?t.innerHTML=r.map(q).join(""):t.innerHTML=I()}catch(r){t.innerHTML=`<div class="alert alert-danger">Failed to load projects: ${i(String(r))}</div>`}}}async function D(e,t){return l(`${e.apiBase}/v1/projects`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(t)})}async function z(e,t){return l(`${e.apiBase}/v1/projects/${t}/archive`,{method:"POST"})}function O(e){e.rootEl.addEventListener("click",async r=>{let n=r.target;if(n.matches(".ga-archive-btn")){let o=parseInt(n.getAttribute("data-project-id")||"",10);if(!o||!confirm("Archive this project? The GitHub repo will be archived but its history is preserved."))return;try{await z(e,o),await h(e)}catch(a){alert("Archive failed: "+a)}}}),e.rootEl.querySelector("#ga-new-project-form")?.addEventListener("submit",async r=>{r.preventDefault();let n=e.rootEl.querySelector("#ga-np-title"),o=e.rootEl.querySelector("#ga-np-description"),a=e.rootEl.querySelector("#ga-np-engine"),c=e.rootEl.querySelector("#ga-np-license"),s=e.rootEl.querySelector("#ga-new-project-error");if(!(!n||!a||!c||!s)){s.classList.add("d-none");try{await D(e,{title:n.value,description:o?.value||null,engine:a.value,license:c.value}),n.value="",o&&(o.value="");let d=document.getElementById("ga-new-project-modal");d&&window.bootstrap?.Modal&&window.bootstrap.Modal.getOrCreateInstance(d).hide(),await h(e)}catch(d){s.textContent="Create failed: "+String(d),s.classList.remove("d-none")}}})}var M={async mount(e){C({apiBase:e.apiBase,page:"dashboard"});let t=null;try{t=await l(`${e.apiBase}/v1/me`)}catch{t=null}if(!t){e.onUnauthenticated?.();return}e.rootEl.querySelector("#ga-dashboard-handle").textContent=t.user.handle,e.rootEl.querySelector("#ga-dashboard-address").textContent=t.user.address;let r=e.rootEl.querySelector("#ga-modal-root");r&&!r.innerHTML.trim()&&(r.innerHTML=N()),O(e),await h(e),await G(e)}};async function G(e){let t=e.rootEl.querySelector("#ga-tile-datasets"),r=e.rootEl.querySelector("#ga-tile-models"),n=e.rootEl.querySelector("#ga-tile-wallet");if(t)try{let o=await l(`${e.apiBase}/v1/datasets/mine`);t.textContent=String(o.datasets.length)}catch{t.textContent="\u2014"}if(r)try{let o=await l(`${e.apiBase}/v1/models/mine`);r.textContent=String(o.models.length)}catch{r.textContent="\u2014"}if(n)try{let o=await l(`${e.apiBase}/v1/tokens/account`);n.textContent=`${o.balance.toLocaleString()} tokens`}catch{n.textContent="\u2014"}}window.GADashboard=M;var Q=M;export{Q as default};
//# sourceMappingURL=ga-dashboard.js.map
