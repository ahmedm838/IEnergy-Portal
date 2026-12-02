/* Bank forms runs inside the portal page (index.html), which holds the
   sign-in, the page bar and an iframe that shows these pages. The working
   memory -- uploads, loaded lists -- lives in that page's RAM, shared by
   every page shown in the iframe, and nothing is kept in browser storage.

   This file also keeps each page in the portal's theme: system, dark or
   light, following whatever the portal page shows. */
(function(){
  function clearOld(){
    // leftovers from the standalone app, including its GitHub token
    for(const storage of [() => localStorage, () => sessionStorage]){
      try{
        const store=storage();
        Object.keys(store).filter(key=>key.startsWith('abk-')).forEach(key=>store.removeItem(key));
      }catch(e){}
    }
  }

  /* The portal's theme: no attribute is dark, data-theme="light" is light.
     Copied from the portal page, and again whenever it changes there. */
  function followTheme(){
    const root=document.documentElement;
    let source=null;
    try{ if(parent !== window) source=parent.document.documentElement; }catch(e){}
    const copy=()=>{
      let light;
      if(source) light=source.getAttribute('data-theme')==='light';
      else{
        let pick=null;
        try{ pick=localStorage.getItem('ienergy_portal_theme'); }catch(e){}
        if(pick!=='light' && pick!=='dark') pick=window.matchMedia && matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
        light=pick==='light';
      }
      if(light) root.setAttribute('data-theme','light'); else root.removeAttribute('data-theme');
    };
    copy();
    if(source) new MutationObserver(copy).observe(source,{attributes:true,attributeFilter:['data-theme']});
  }

  /* Every move to another Bank forms page asks the server for that page
     again instead of reusing a copy the browser kept, so a new release
     shows the moment it is published (GitHub Pages and cPanel let
     browsers keep pages for a while). The pages are small; the scripts
     and styles they load are still cached by their ?v= number. */
  function freshLinks(){
    document.addEventListener('click',e=>{
      if(e.defaultPrevented || e.button!==0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a=e.target.closest && e.target.closest('a[href]');
      if(!a || a.target==='_blank' || a.hasAttribute('download') || (a.getAttribute('href')||'').startsWith('#')) return;
      let url;
      try{ url=new URL(a.getAttribute('href'),location.href); }catch(err){ return; }
      if(url.origin!==location.origin || !/\.html$/.test(url.pathname)) return;
      const here=location.pathname.replace(/[^/]*$/,'');
      if(!url.pathname.startsWith(here)) return;   // only pages of Bank forms itself
      url.searchParams.set('r',Date.now());
      a.href=url.pathname+url.search+url.hash;
    },true);
  }

  if(window.BANK_FORMS_WORKSPACE || window.BANK_FORMS_STANDALONE){
    clearOld();
    window.BankFormsMemory=Object.create(null);
    return;
  }
  followTheme();
  try{
    if(parent !== window && parent.BANK_FORMS_WORKSPACE){
      window.BankFormsMemory=parent.BankFormsMemory;
      /* Typing and clicking in here is activity for the portal's idle
         sign-out, which only watches its own window. Passed up, at most
         once every few seconds. */
      let last=0;
      const pass=()=>{
        const now=Date.now();
        if(now-last<5000) return;
        last=now;
        try{ parent.dispatchEvent(new Event('keydown')); }catch(e){}
      };
      for(const name of ['mousedown','mousemove','keydown','touchstart','wheel','scroll'])
        window.addEventListener(name,pass,{passive:true,capture:true});
      freshLinks();
      return;
    }
  }catch(e){}
  window.BankFormsMemory=Object.create(null);
  // every entry point opens through the portal page
  location.replace('index.html');
})();
