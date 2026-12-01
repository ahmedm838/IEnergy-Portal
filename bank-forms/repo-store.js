/* The Bank forms lists -- banks, suppliers, transactions and form defaults --
   kept in the portal database (table bank_forms_data), one row per list.

   They used to be Excel files committed to a public GitHub repository with
   a personal token. Now the portal sign-in is the key: only accounts that
   may open Bank forms (Settings > Page access) can read or save them, and
   the database enforces that, not this page.

   Every save carries the version it was loaded at, so a save made on top
   of somebody else's newer change is refused instead of overwriting it. */
window.RepoStore = (() => {
  const memory=window.BankFormsMemory;
  const versions={};

  function client(){
    let auth=null;
    try{ auth=(parent !== window && parent.IEnergyAuth) || window.IEnergyAuth; }catch(e){ auth=window.IEnergyAuth; }
    if(!auth || !auth.getClient) return Promise.reject(new Error('Open Bank forms from the portal to load its lists.'));
    return auth.getClient();
  }

  function failed(error){
    const text=String(error && (error.message || error) || '');
    if(/JWT|auth|401/i.test(text)) return new Error('Your portal session has ended. Sign in again, then retry. Your changes have not been saved.');
    return new Error('Database request failed ('+text+'). Your changes have not been saved.');
  }

  /* Loaded lists are kept in the workspace's RAM (shared by every page in
     the iframe), so moving between pages does not ask again. A copy younger
     than FRESH_MS is used as it is. */
  /* Five minutes, from thirty seconds. Every save still carries the
     version it was loaded at, so a copy that has gone out of date can
     never overwrite a newer one -- the save is refused and says so -- and
     the transactions list, which matters most, is still read fresh where
     it is checked. */
  const FRESH_MS=5*60*1000;
  const cache=memory.repoCache || (memory.repoCache=Object.create(null));
  const copy=value=>JSON.parse(JSON.stringify(value));
  const pending={};

  function load(kind,options){
    if(window.BANK_FORMS_STANDALONE) return Promise.resolve(memory['abk-'+kind]||[]);
    const fresh=options && options.fresh;
    const hit=cache[kind];
    if(hit && !fresh && Date.now()-hit.at<FRESH_MS){versions[kind]=hit.version;return Promise.resolve(copy(hit.rows));}
    // two callers asking at once share one request
    if(!pending[kind]) pending[kind]=fetchKind(kind).finally(()=>{delete pending[kind];});
    return pending[kind].then(copy);
  }

  async function fetchKind(kind){
    const supabase=await client();
    const {data,error}=await supabase.from('bank_forms_data').select('rows, version').eq('kind',kind).maybeSingle();
    if(error) throw failed(error);
    if(!data) throw new Error('You do not have access to the Bank forms lists. Ask a super admin to allow Bank forms for your role.');
    const empty=kind==='defaults' ? {} : [];
    const rows=data.rows==null ? empty : data.rows;
    versions[kind]=data.version;
    cache[kind]={rows:copy(rows),version:data.version,at:Date.now()};
    return rows;
  }

  async function save(kind,rows){
    if(window.BANK_FORMS_STANDALONE) throw new Error('Open Bank forms from the portal to save changes.');
    if(memory.repoSaving) throw new Error('Another save is in progress. Please try again when it finishes.');
    memory.repoSaving=true;
    try {
      if(versions[kind]==null && cache[kind]) versions[kind]=cache[kind].version;
      if(versions[kind]==null) throw new Error('The list has not loaded. Reload before saving.');
      const supabase=await client();
      const next=versions[kind]+1;
      const {data,error}=await supabase.from('bank_forms_data')
        .update({rows,version:next})
        .eq('kind',kind).eq('version',versions[kind])
        .select('version');
      if(error) throw failed(error);
      if(!data || !data.length) throw new Error('This list was changed by someone else. Export your edits, then reload and apply them to the latest list.');
      versions[kind]=data[0].version;
      // what was just written is the newest copy; no need to download it again
      cache[kind]={rows:copy(rows),version:data[0].version,at:Date.now()};
    }finally{memory.repoSaving=false;}
  }

  // Nothing to connect any more: the portal session is the connection.
  function connect(){ return Promise.resolve(); }

  return {load,save,connect};
})();
