var S=/\b(?:https?|wss?|blob|file):\/\/[^\s"'<>()`]+/gi,L=/(^|[\s"'(=`])(\/[A-Za-z0-9._~%!$&*+,;@\/-]*)([?#][^\s"'<>()`]*)/g,m=/(:\d+(?::\d+)?)$/;function T(e){return/^\d{6,}$/.test(e)?!0:e.length<8?!1:!!(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(e)||/^(0x)?[0-9a-f]{12,}$/i.test(e)||/^[A-Za-z0-9_-]{16,}$/.test(e)&&/\d/.test(e)&&/[A-Za-z]/.test(e)||/^GA-[A-Z0-9-]{6,}$/.test(e)&&/\d/.test(e))}function u(e){return e.split("/").map(t=>{let r=t.match(/^(.*?)(\.[a-z0-9]{1,5})?$/i),n=r?r[1]:t;return T(n)?":id"+(r?.[2]&&!/^\.\d/.test(r[2])?r[2]:""):t}).join("/")}function x(e){let t=e.search(/[?#]/),r=t<0?e:e.slice(0,t),n=t<0?"":e.slice(t),a=t<0?"":n.match(m)?.[1]??"",o=r.match(/^([a-z]+:\/\/[^/]*)(\/.*)?$/i);if(!o)return r+a;let c=o[2]??"",s=c.match(m),d=s?c.slice(0,-s[1].length):c;return o[1]+u(d)+(s?s[1]:"")+a}function p(e){return e&&e.replace(S,t=>x(t)).replace(L,(t,r,n,a)=>r+u(n)+(a.match(m)?.[1]??""))}function f(e,t){try{let r=new URL(e,t);return r.origin+u(r.pathname)}catch{return u(e.split("?")[0].split("#")[0])}}var g=new Set,M=10,v=!1,b=null;function y(e){v||(v=!0,b=e,window.addEventListener("error",t=>{let r=t.error&&t.error.message||t.message||"unknown_error",n=t.error&&t.error.stack||`at ${t.filename??""}:${t.lineno??0}:${t.colno??0}`;E(r,n,t.error?.name)}),window.addEventListener("unhandledrejection",t=>{let r=t.reason,n=r instanceof Error?r.message:typeof r=="string"?r:"unhandled_rejection",a=r instanceof Error?r.stack??"":"";E(n,a,r instanceof Error?r.name:"UnhandledRejection")}))}function k(e){return f(e,location.origin).slice(0,200)}async function E(e,t,r){if(!b||g.size>=M)return;let n=b,a=n.body?.(n.page,String(t),r)??{message:p(String(e)).slice(0,500),stack:p(String(t)).slice(0,4e3),page:p(n.page),url:k(location.href),ts:Date.now()},o=`${e}::${t.slice(0,80)}`;if(!g.has(o)){g.add(o);try{await fetch(`${n.apiBase}/v1/internal/client-error`,{method:"POST",credentials:"include",headers:{"Content-Type":"application/json"},body:JSON.stringify(a),keepalive:!0})}catch{}}}var w=e=>encodeURIComponent(String(e));var $=e=>`/p/?id=${w(e)}`,j=e=>`/studio/?project=${w(e)}`;var B={draft:"Draft",published:"Published",minted:"Minted",archived:"Archived"};function R(e){return`<span class="${`ga-badge ga-badge-${e}`}">${B[e]||e}</span>`}function i(e){return e.replace(/[&<>"']/g,t=>{switch(t){case"&":return"&amp;";case"<":return"&lt;";case">":return"&gt;";case'"':return"&quot;";default:return"&#39;"}})}function H(e){let t=e.status==="archived",r=e.repo_url?`<a href="${i(e.repo_url)}" target="_blank" rel="noopener" class="ga-card-link">View repo \u2192</a>`:"",n=t?"":`<a href="${i(j(e.id))}" class="ga-card-link" data-open-studio>Open in Studio</a>`,a=`<a href="${i($(e.id))}" class="ga-card-link">View page</a>`,o=t?"":`<button class="btn btn-link p-0 text-danger ga-archive-btn" data-project-id="${e.id}">Archive</button>`;return`
    <article class="ga-project-card" data-project-id="${e.id}">
      <header>
        <h3 class="h5 mb-1">${i(e.title)}</h3>
        <p class="small text-muted mb-2">${i(e.engine)} \xB7 ${i(e.license)}</p>
      </header>
      <p class="small mb-3">${i(e.description||"No description yet.")}</p>
      <footer class="d-flex justify-content-between align-items-center">
        <div>${R(e.status)}</div>
        <div class="d-flex gap-3 align-items-center">
          ${n}
          ${a}
          ${r}
          ${o}
        </div>
      </footer>
    </article>
  `}function A(){return`
    <div class="ga-empty p-6 text-center">
      <h3 class="h5 mb-2">No projects yet.</h3>
      <p class="small text-muted mb-0">Click "New project" to create your first generative-art repo.</p>
    </div>
  `}function P(){return`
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
  `}async function l(e,t){let r=await fetch(e,{credentials:"include",...t});if(!r.ok){let n="";try{n=JSON.stringify(await r.json())}catch{}throw new Error(`${r.status}: ${n||r.statusText}`)}return await r.json()}async function h(e){let t=e.rootEl.querySelector("#ga-project-list");if(t){t.innerHTML='<div class="text-center p-4 text-muted">Loading\u2026</div>';try{let{projects:r}=await l(`${e.apiBase}/v1/projects/mine`);r.length?t.innerHTML=r.map(H).join(""):t.innerHTML=A()}catch(r){t.innerHTML=`<div class="alert alert-danger">Failed to load projects: ${i(String(r))}</div>`}}}async function U(e,t){return l(`${e.apiBase}/v1/projects`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(t)})}async function _(e,t){return l(`${e.apiBase}/v1/projects/${t}/archive`,{method:"POST"})}function q(e){e.rootEl.addEventListener("click",async r=>{let n=r.target;if(n.matches(".ga-archive-btn")){let a=parseInt(n.getAttribute("data-project-id")||"",10);if(!a||!confirm("Archive this project? The GitHub repo will be archived but its history is preserved."))return;try{await _(e,a),await h(e)}catch(o){alert("Archive failed: "+o)}}}),e.rootEl.querySelector("#ga-new-project-form")?.addEventListener("submit",async r=>{r.preventDefault();let n=e.rootEl.querySelector("#ga-np-title"),a=e.rootEl.querySelector("#ga-np-description"),o=e.rootEl.querySelector("#ga-np-engine"),c=e.rootEl.querySelector("#ga-np-license"),s=e.rootEl.querySelector("#ga-new-project-error");if(!(!n||!o||!c||!s)){s.classList.add("d-none");try{await U(e,{title:n.value,description:a?.value||null,engine:o.value,license:c.value}),n.value="",a&&(a.value="");let d=document.getElementById("ga-new-project-modal");d&&window.bootstrap?.Modal&&window.bootstrap.Modal.getOrCreateInstance(d).hide(),await h(e)}catch(d){s.textContent="Create failed: "+String(d),s.classList.remove("d-none")}}})}var C={async mount(e){y({apiBase:e.apiBase,page:"dashboard"});let t=null;try{t=await l(`${e.apiBase}/v1/me`)}catch{t=null}if(!t){e.onUnauthenticated?.();return}e.rootEl.querySelector("#ga-dashboard-handle").textContent=t.user.handle,e.rootEl.querySelector("#ga-dashboard-address").textContent=t.user.address;let r=e.rootEl.querySelector("#ga-modal-root");r&&!r.innerHTML.trim()&&(r.innerHTML=P()),q(e),await h(e),await D(e)}};async function D(e){let t=e.rootEl.querySelector("#ga-tile-datasets"),r=e.rootEl.querySelector("#ga-tile-models"),n=e.rootEl.querySelector("#ga-tile-wallet");if(t)try{let a=await l(`${e.apiBase}/v1/datasets/mine`);t.textContent=String(a.datasets.length)}catch{t.textContent="\u2014"}if(r)try{let a=await l(`${e.apiBase}/v1/models/mine`);r.textContent=String(a.models.length)}catch{r.textContent="\u2014"}if(n)try{let a=await l(`${e.apiBase}/v1/tokens/account`);n.textContent=`${a.balance.toLocaleString()} tokens`}catch{n.textContent="\u2014"}}window.GADashboard=C;var Y=C;export{Y as default};
//# sourceMappingURL=ga-dashboard.js.map
