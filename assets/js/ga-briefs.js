var S=e=>encodeURIComponent(String(e)),h=e=>`/u/?handle=${S(e)}`;var w=e=>`/briefs/show/?id=${S(e)}`;var E=["textile","fashion","architecture","product","gallery","collab","other"],f={textile:"Textile",fashion:"Fashion",architecture:"Architecture",product:"Product",gallery:"Gallery",collab:"Collab",other:"Other"};function i(e){return e.replace(/[&<>"']/g,u=>{switch(u){case"&":return"&amp;";case"<":return"&lt;";case">":return"&gt;";case'"':return"&quot;";default:return"&#39;"}})}function y(e){try{return new Date(e*1e3).toLocaleDateString(void 0,{year:"numeric",month:"short",day:"numeric"})}catch{return""}}function T(e){let r=i(e.replace(/\r\n?/g,`
`)).split(`
`),a=[],t=0,l=s=>(s=s.replace(/`([^`\n]+)`/g,(d,n)=>`<code>${n}</code>`),s=s.replace(/\*\*([^*\n]+)\*\*/g,"<strong>$1</strong>"),s=s.replace(/__([^_\n]+)__/g,"<strong>$1</strong>"),s=s.replace(/(^|\W)\*([^*\n]+)\*(?!\*)/g,"$1<em>$2</em>"),s=s.replace(/(^|\W)_([^_\n]+)_(?!_)/g,"$1<em>$2</em>"),s=s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g,(d,n,o)=>`<a href="${o}" rel="noopener nofollow ugc" target="_blank">${n}</a>`),s);for(;t<r.length;){let s=r[t];if(/^\s*$/.test(s)){t++;continue}let d=/^(#{1,3})\s+(.*)$/.exec(s);if(d){let o=d[1].length+2;a.push(`<h${o}>${l(d[2])}</h${o}>`),t++;continue}if(/^&gt;\s?/.test(s)){let o=[];for(;t<r.length&&/^&gt;\s?/.test(r[t]);)o.push(l(r[t].replace(/^&gt;\s?/,""))),t++;a.push(`<blockquote>${o.join("<br>")}</blockquote>`);continue}if(/^[-*]\s+/.test(s)){let o=[];for(;t<r.length&&/^[-*]\s+/.test(r[t]);)o.push(`<li>${l(r[t].replace(/^[-*]\s+/,""))}</li>`),t++;a.push(`<ul>${o.join("")}</ul>`);continue}if(/^\d+\.\s+/.test(s)){let o=[];for(;t<r.length&&/^\d+\.\s+/.test(r[t]);)o.push(`<li>${l(r[t].replace(/^\d+\.\s+/,""))}</li>`),t++;a.push(`<ol>${o.join("")}</ol>`);continue}if(/^---+\s*$/.test(s)){a.push("<hr>"),t++;continue}let n=[];for(;t<r.length&&r[t].trim()!==""&&!/^(#{1,3}\s|&gt;\s?|[-*]\s+|\d+\.\s+|---+\s*$)/.test(r[t]);)n.push(l(r[t])),t++;a.push(`<p>${n.join("<br>")}</p>`)}return a.join(`
`)}async function _(e,u){let r;try{r=await fetch(`${e}${u}`,{credentials:"include"})}catch{return{__status:0}}return r.ok?await r.json():{__status:r.status}}async function B(e,u,r){let a=await fetch(`${e}${u}`,{method:"POST",credentials:"include",headers:{"Content-Type":"application/json"},body:JSON.stringify(r)}),t=await a.json().catch(()=>({}));return a.ok?{ok:!0,data:t}:{ok:!1,status:a.status,data:t}}function L(e){return typeof e=="object"&&e!==null&&"__status"in e}async function I(e){let r=new URLSearchParams(window.location.search).get("industry"),a=r&&E.includes(r)?r:"",t=["",...E].map(n=>{let o=n===""?"All":f[n],c=n===a?" ga-chip-active":"",b=n===""?"/briefs/":`/briefs/?industry=${encodeURIComponent(n)}`;return`<a class="ga-chip${c}" href="${b}">${i(o)}</a>`}).join("");e.rootEl.innerHTML=`
    <header class="mb-4">
      <h1 class="h2 mb-2">Briefs</h1>
      <p class="text-muted small mb-3">
        Open commissions and collaboration calls. Sign in to
        <a href="/briefs/new/">post a brief</a>.
      </p>
      <nav class="ga-chips">${t}</nav>
    </header>
    <div id="ga-briefs-list" aria-busy="true">
      <p class="text-muted small">Loading briefs\u2026</p>
    </div>
  `;let l=e.rootEl.querySelector("#ga-briefs-list");if(!l)return;let s=a?`?industry=${encodeURIComponent(a)}`:"",d=await _(e.apiBase,`/v1/briefs${s}`);if(L(d)){l.innerHTML=`<p class="text-danger small">Couldn't load briefs (HTTP ${d.__status}).</p>`,l.removeAttribute("aria-busy");return}if(d.briefs.length===0){l.innerHTML=`
      <div class="ga-empty">
        <p class="text-muted small mb-3">
          ${a?`No open briefs in ${i(f[a])} yet.`:"No open briefs yet."}
        </p>
        <a href="/briefs/new/" class="btn btn-accent rounded-0">Post the first one</a>
      </div>
    `,l.removeAttribute("aria-busy");return}l.innerHTML=d.briefs.map(n=>{let o=i(n.author.handle),c=i(n.author.display_name||n.author.handle),b=i(f[n.industry]||n.industry),p=n.budget?`\xB7 ${i(n.budget)} ETH`:"",$=n.deadline?`\xB7 deadline ${i(y(n.deadline))}`:"";return`
      <article class="ga-brief-card">
        <p class="ga-brief-meta">
          <span class="ga-brief-industry">${b}</span>
          \xB7 <a href="${i(h(n.author.handle))}">@${o}</a>
          \xB7 ${i(y(n.created_at))}
          ${p} ${$}
        </p>
        <h2 class="h5 mb-1"><a href="${w(n.id)}">${i(n.title)}</a></h2>
        <p class="text-muted small mb-0">${i(n.body_snippet)}</p>
      </article>
    `}).join(""),l.removeAttribute("aria-busy")}async function P(e){let u=await _(e.apiBase,"/v1/me");if(L(u)){e.rootEl.innerHTML=`
      <div class="text-center py-10">
        <h1 class="h3 mb-3">Sign in to post a brief.</h1>
        <p class="text-muted mb-4">Connect your wallet so others can find and contact you.</p>
        <a href="/connect/" class="btn btn-accent rounded-0">Connect wallet</a>
      </div>
    `;return}let r=E.map(c=>`<option value="${c}">${i(f[c])}</option>`).join("");e.rootEl.innerHTML=`
    <header class="mb-4">
      <h1 class="h2 mb-1">Post a brief</h1>
      <p class="small text-muted mb-0">
        Posting as <a href="${i(h(u.user.handle))}" class="ga-mono">@${i(u.user.handle)}</a>.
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
  `;let a=e.rootEl.querySelector("#ga-brief-form"),t=e.rootEl.querySelector("#ga-brief-error"),l=e.rootEl.querySelector("#ga-brief-body"),s=e.rootEl.querySelector("#ga-brief-body-count"),d=e.rootEl.querySelector("#ga-brief-preview"),n=e.rootEl.querySelector("#ga-brief-submit"),o=()=>{s.textContent=String(l.value.length),d.innerHTML=l.value?T(l.value):""};l.addEventListener("input",o),a.addEventListener("submit",async c=>{c.preventDefault(),t.classList.add("d-none"),n.disabled=!0;let b=e.rootEl.querySelector("#ga-brief-industry").value,p=e.rootEl.querySelector("#ga-brief-title").value.trim(),$=l.value.trim(),x=e.rootEl.querySelector("#ga-brief-budget").value.trim(),H=e.rootEl.querySelector("#ga-brief-deadline").value,v={industry:b,title:p,body:$};if(x&&(v.budget=x),H){let g=Date.parse(`${H}T23:59:59Z`);Number.isFinite(g)&&(v.deadline=Math.floor(g/1e3))}let m=await B(e.apiBase,"/v1/briefs",v);if(!m.ok){let g=m.data&&typeof m.data=="object"&&"error"in m.data?String(m.data.error):`HTTP ${m.status}`;t.textContent=`Couldn't post (${g}).`,t.classList.remove("d-none"),n.disabled=!1;return}window.location.href=w(m.data.brief.id)})}async function q(e){let u=new URLSearchParams(window.location.search),r=parseInt(u.get("id")||"",10);if(!Number.isFinite(r)||r<1){e.rootEl.innerHTML='<p class="text-danger small">Missing brief id.</p>';return}let a=await _(e.apiBase,`/v1/briefs/${r}`);if(L(a)){a.__status===404?e.rootEl.innerHTML=`
        <div class="text-center py-10">
          <h1 class="h3 mb-3">Brief not found</h1>
          <p class="text-muted"><a href="/briefs/">Back to all briefs</a></p>
        </div>
      `:e.rootEl.innerHTML=`<p class="text-danger small">Couldn't load (HTTP ${a.__status}).</p>`;return}let t=a.brief,l=i(t.author.handle),s=i(t.author.display_name||t.author.handle),d=i(f[t.industry]||t.industry),n=t.budget?`<span>Budget \xB7 ${i(t.budget)} ETH</span>`:"",o=t.deadline?`<span>Deadline \xB7 ${i(y(t.deadline))}</span>`:"";e.rootEl.innerHTML=`
    <article class="ga-brief-detail">
      <p class="ga-brief-meta">
        <span class="ga-brief-industry">${d}</span>
        \xB7 By <a href="${i(h(t.author.handle))}">${s}</a>
        \xB7 ${i(y(t.created_at))}
      </p>
      <h1 class="h2 mb-3">${i(t.title)}</h1>
      <div class="ga-brief-facts mb-4">${n} ${o}</div>
      <div class="ga-brief-body"></div>
      <hr>
      <div class="ga-brief-apply">
        <button type="button" class="btn btn-accent rounded-0" id="ga-brief-apply" disabled aria-disabled="true">Respond</button>
        <span id="ga-brief-apply-msg" class="small text-muted ms-3">Responses aren't open yet \u2014 the commissioner can't be notified, so nothing would be sent.</span>
      </div>
    </article>
  `;let c=e.rootEl.querySelector(".ga-brief-body");c.innerHTML=T(t.body);let b=e.rootEl.querySelector("#ga-brief-apply"),p=e.rootEl.querySelector("#ga-brief-apply-msg");b.addEventListener("click",()=>{p.classList.remove("d-none"),b.disabled=!0})}var M={mountList:I,mountNew:P,mountDetail:q,_renderMarkdown:T};window.GABriefs=M;var U=M;export{U as default};
//# sourceMappingURL=ga-briefs.js.map
