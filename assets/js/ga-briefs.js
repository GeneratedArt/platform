var $=["textile","fashion","architecture","product","gallery","collab","other"],f={textile:"Textile",fashion:"Fashion",architecture:"Architecture",product:"Product",gallery:"Gallery",collab:"Collab",other:"Other"};function l(t){return t.replace(/[&<>"']/g,u=>{switch(u){case"&":return"&amp;";case"<":return"&lt;";case">":return"&gt;";case'"':return"&quot;";default:return"&#39;"}})}function h(t){try{return new Date(t*1e3).toLocaleDateString(void 0,{year:"numeric",month:"short",day:"numeric"})}catch{return""}}function T(t){let r=l(t.replace(/\r\n?/g,`
`)).split(`
`),a=[],e=0,o=s=>(s=s.replace(/`([^`\n]+)`/g,(d,n)=>`<code>${n}</code>`),s=s.replace(/\*\*([^*\n]+)\*\*/g,"<strong>$1</strong>"),s=s.replace(/__([^_\n]+)__/g,"<strong>$1</strong>"),s=s.replace(/(^|\W)\*([^*\n]+)\*(?!\*)/g,"$1<em>$2</em>"),s=s.replace(/(^|\W)_([^_\n]+)_(?!_)/g,"$1<em>$2</em>"),s=s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g,(d,n,i)=>`<a href="${i}" rel="noopener nofollow ugc" target="_blank">${n}</a>`),s);for(;e<r.length;){let s=r[e];if(/^\s*$/.test(s)){e++;continue}let d=/^(#{1,3})\s+(.*)$/.exec(s);if(d){let i=d[1].length+2;a.push(`<h${i}>${o(d[2])}</h${i}>`),e++;continue}if(/^&gt;\s?/.test(s)){let i=[];for(;e<r.length&&/^&gt;\s?/.test(r[e]);)i.push(o(r[e].replace(/^&gt;\s?/,""))),e++;a.push(`<blockquote>${i.join("<br>")}</blockquote>`);continue}if(/^[-*]\s+/.test(s)){let i=[];for(;e<r.length&&/^[-*]\s+/.test(r[e]);)i.push(`<li>${o(r[e].replace(/^[-*]\s+/,""))}</li>`),e++;a.push(`<ul>${i.join("")}</ul>`);continue}if(/^\d+\.\s+/.test(s)){let i=[];for(;e<r.length&&/^\d+\.\s+/.test(r[e]);)i.push(`<li>${o(r[e].replace(/^\d+\.\s+/,""))}</li>`),e++;a.push(`<ol>${i.join("")}</ol>`);continue}if(/^---+\s*$/.test(s)){a.push("<hr>"),e++;continue}let n=[];for(;e<r.length&&r[e].trim()!==""&&!/^(#{1,3}\s|&gt;\s?|[-*]\s+|\d+\.\s+|---+\s*$)/.test(r[e]);)n.push(o(r[e])),e++;a.push(`<p>${n.join("<br>")}</p>`)}return a.join(`
`)}async function E(t,u){let r;try{r=await fetch(`${t}${u}`,{credentials:"include"})}catch{return{__status:0}}return r.ok?await r.json():{__status:r.status}}async function M(t,u,r){let a=await fetch(`${t}${u}`,{method:"POST",credentials:"include",headers:{"Content-Type":"application/json"},body:JSON.stringify(r)}),e=await a.json().catch(()=>({}));return a.ok?{ok:!0,data:e}:{ok:!1,status:a.status,data:e}}function w(t){return typeof t=="object"&&t!==null&&"__status"in t}async function S(t){let r=new URLSearchParams(window.location.search).get("industry"),a=r&&$.includes(r)?r:"",e=["",...$].map(n=>{let i=n===""?"All":f[n],c=n===a?" ga-chip-active":"",b=n===""?"/briefs/":`/briefs/?industry=${encodeURIComponent(n)}`;return`<a class="ga-chip${c}" href="${b}">${l(i)}</a>`}).join("");t.rootEl.innerHTML=`
    <header class="mb-4">
      <h1 class="h2 mb-2">Briefs</h1>
      <p class="text-muted small mb-3">
        Open commissions and collaboration calls. Sign in to
        <a href="/briefs/new/">post a brief</a>.
      </p>
      <nav class="ga-chips">${e}</nav>
    </header>
    <div id="ga-briefs-list" aria-busy="true">
      <p class="text-muted small">Loading briefs\u2026</p>
    </div>
  `;let o=t.rootEl.querySelector("#ga-briefs-list");if(!o)return;let s=a?`?industry=${encodeURIComponent(a)}`:"",d=await E(t.apiBase,`/v1/briefs${s}`);if(w(d)){o.innerHTML=`<p class="text-danger small">Couldn't load briefs (HTTP ${d.__status}).</p>`,o.removeAttribute("aria-busy");return}if(d.briefs.length===0){o.innerHTML=`
      <div class="ga-empty">
        <p class="text-muted small mb-3">
          ${a?`No open briefs in ${l(f[a])} yet.`:"No open briefs yet."}
        </p>
        <a href="/briefs/new/" class="btn btn-accent rounded-0">Post the first one</a>
      </div>
    `,o.removeAttribute("aria-busy");return}o.innerHTML=d.briefs.map(n=>{let i=l(n.author.handle),c=l(n.author.display_name||n.author.handle),b=l(f[n.industry]||n.industry),p=n.budget?`\xB7 ${l(n.budget)} ETH`:"",y=n.deadline?`\xB7 deadline ${l(h(n.deadline))}`:"";return`
      <article class="ga-brief-card">
        <p class="ga-brief-meta">
          <span class="ga-brief-industry">${b}</span>
          \xB7 <a href="/@${i}/">@${i}</a>
          \xB7 ${l(h(n.created_at))}
          ${p} ${y}
        </p>
        <h2 class="h5 mb-1"><a href="/briefs/${n.id}/">${l(n.title)}</a></h2>
        <p class="text-muted small mb-0">${l(n.body_snippet)}</p>
      </article>
    `}).join(""),o.removeAttribute("aria-busy")}async function x(t){let u=await E(t.apiBase,"/v1/me");if(w(u)){t.rootEl.innerHTML=`
      <div class="text-center py-10">
        <h1 class="h3 mb-3">Sign in to post a brief.</h1>
        <p class="text-muted mb-4">Connect your wallet so others can find and contact you.</p>
        <a href="/connect/" class="btn btn-accent rounded-0">Connect wallet</a>
      </div>
    `;return}let r=$.map(c=>`<option value="${c}">${l(f[c])}</option>`).join("");t.rootEl.innerHTML=`
    <header class="mb-4">
      <h1 class="h2 mb-1">Post a brief</h1>
      <p class="small text-muted mb-0">
        Posting as <a href="/@${l(u.user.handle)}/" class="ga-mono">@${l(u.user.handle)}</a>.
        5 briefs per day. Markdown is supported in the body.
      </p>
    </header>
    <div id="ga-brief-error" class="alert alert-danger d-none small" role="alert"></div>
    <form id="ga-brief-form">
      <div class="mb-4">
        <label class="form-label small" for="ga-brief-industry">Industry</label>
        <select id="ga-brief-industry" class="form-select rounded-0" required>${r}</select>
      </div>
      <div class="mb-4">
        <label class="form-label small" for="ga-brief-title">Title</label>
        <input type="text" id="ga-brief-title" class="form-control rounded-0" maxlength="200" required />
      </div>
      <div class="mb-4">
        <label class="form-label small" for="ga-brief-body">Body (markdown)</label>
        <textarea id="ga-brief-body" class="form-control rounded-0" rows="10" maxlength="10000" required></textarea>
        <p class="form-text small text-muted"><span id="ga-brief-body-count">0</span>/10000</p>
      </div>
      <div class="row gx-3">
        <div class="col-md-6 mb-4">
          <label class="form-label small" for="ga-brief-budget">Budget (ETH, optional)</label>
          <input type="text" id="ga-brief-budget" class="form-control rounded-0" pattern="^\\d+(\\.\\d{1,18})?$" placeholder="0.5" />
        </div>
        <div class="col-md-6 mb-4">
          <label class="form-label small" for="ga-brief-deadline">Deadline (optional)</label>
          <input type="date" id="ga-brief-deadline" class="form-control rounded-0" />
        </div>
      </div>
      <div class="mb-4">
        <details>
          <summary class="small text-muted">Preview</summary>
          <div id="ga-brief-preview" class="ga-brief-body mt-3"></div>
        </details>
      </div>
      <button type="submit" class="btn btn-accent rounded-0" id="ga-brief-submit">Post brief</button>
    </form>
  `;let a=t.rootEl.querySelector("#ga-brief-form"),e=t.rootEl.querySelector("#ga-brief-error"),o=t.rootEl.querySelector("#ga-brief-body"),s=t.rootEl.querySelector("#ga-brief-body-count"),d=t.rootEl.querySelector("#ga-brief-preview"),n=t.rootEl.querySelector("#ga-brief-submit"),i=()=>{s.textContent=String(o.value.length),d.innerHTML=o.value?T(o.value):""};o.addEventListener("input",i),a.addEventListener("submit",async c=>{c.preventDefault(),e.classList.add("d-none"),n.disabled=!0;let b=t.rootEl.querySelector("#ga-brief-industry").value,p=t.rootEl.querySelector("#ga-brief-title").value.trim(),y=o.value.trim(),_=t.rootEl.querySelector("#ga-brief-budget").value.trim(),L=t.rootEl.querySelector("#ga-brief-deadline").value,v={industry:b,title:p,body:y};if(_&&(v.budget=_),L){let g=Date.parse(`${L}T23:59:59Z`);Number.isFinite(g)&&(v.deadline=Math.floor(g/1e3))}let m=await M(t.apiBase,"/v1/briefs",v);if(!m.ok){let g=m.data&&typeof m.data=="object"&&"error"in m.data?String(m.data.error):`HTTP ${m.status}`;e.textContent=`Couldn't post (${g}).`,e.classList.remove("d-none"),n.disabled=!1;return}window.location.href=`/briefs/${m.data.brief.id}/`})}async function B(t){let u=new URLSearchParams(window.location.search),r=parseInt(u.get("id")||"",10);if(!Number.isFinite(r)||r<1){t.rootEl.innerHTML='<p class="text-danger small">Missing brief id.</p>';return}let a=await E(t.apiBase,`/v1/briefs/${r}`);if(w(a)){a.__status===404?t.rootEl.innerHTML=`
        <div class="text-center py-10">
          <h1 class="h3 mb-3">Brief not found</h1>
          <p class="text-muted"><a href="/briefs/">Back to all briefs</a></p>
        </div>
      `:t.rootEl.innerHTML=`<p class="text-danger small">Couldn't load (HTTP ${a.__status}).</p>`;return}let e=a.brief,o=l(e.author.handle),s=l(e.author.display_name||e.author.handle),d=l(f[e.industry]||e.industry),n=e.budget?`<span>Budget \xB7 ${l(e.budget)} ETH</span>`:"",i=e.deadline?`<span>Deadline \xB7 ${l(h(e.deadline))}</span>`:"";t.rootEl.innerHTML=`
    <article class="ga-brief-detail">
      <p class="ga-brief-meta">
        <span class="ga-brief-industry">${d}</span>
        \xB7 By <a href="/@${o}/">${s}</a>
        \xB7 ${l(h(e.created_at))}
      </p>
      <h1 class="h2 mb-3">${l(e.title)}</h1>
      <div class="ga-brief-facts mb-4">${n} ${i}</div>
      <div class="ga-brief-body"></div>
      <hr>
      <div class="ga-brief-apply">
        <button type="button" class="btn btn-accent rounded-0" id="ga-brief-apply" disabled aria-disabled="true">Respond</button>
        <span id="ga-brief-apply-msg" class="small text-muted ms-3">Responses aren't open yet \u2014 the commissioner can't be notified, so nothing would be sent.</span>
      </div>
    </article>
  `;let c=t.rootEl.querySelector(".ga-brief-body");c.innerHTML=T(e.body);let b=t.rootEl.querySelector("#ga-brief-apply"),p=t.rootEl.querySelector("#ga-brief-apply-msg");b.addEventListener("click",()=>{p.classList.remove("d-none"),b.disabled=!0})}var H={mountList:S,mountNew:x,mountDetail:B,_renderMarkdown:T};window.GABriefs=H;var P=H;export{P as default};
//# sourceMappingURL=ga-briefs.js.map
