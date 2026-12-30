// Inline only in authenticated internal documents. The iframe never gets
// a bearer token, an arbitrary request primitive or a reference to the host.
export const bridge = `<script>
(() => {
  const channel = new MessageChannel();
  const port = channel.port1;
  const pending = new Map();
  let serial = 0;
  port.onmessage = ({data}) => {
    const call = pending.get(data.id);
    if (!call) return;
    pending.delete(data.id);
    clearTimeout(call.timer);
    if (data.error || data.result?.isError) call.reject(new Error("operation_failed"));
    else call.resolve(data.result);
  };
  function request(method, params) {
    return new Promise((resolve, reject) => {
      const id = ++serial;
      port.postMessage({jsonrpc:"2.0", id, method, params});
      const timer=setTimeout(()=>{pending.delete(id);reject(new Error("timeout"));},150000);
      pending.set(id, {resolve, reject, timer});
    });
  }
  const ready=request("ui/initialize", {
    protocolVersion:"2026-01-26",appInfo:{name:"OTeam app",version:"1.0.0"},appCapabilities:{}
  }).then(()=>port.postMessage({jsonrpc:"2.0",method:"ui/notifications/initialized"}));
  async function call(name,args={}) {
    await ready;
    const result = await request("tools/call", {name, arguments:args});
    return JSON.parse(result.content[0].text);
  }
  const table = name => {
    const run = (op, args) => call("records",{...args,op,table:name});
    return Object.freeze({
      list: options => run("list",options),
      insert: data => run("insert",{data}),
      update: (row,data) => run("update",{id:row.id,revision:row.revision,data}),
      delete: row => run("delete",{id:row.id,revision:row.revision}),
      summary: field => run("summary",{field}),
      watch: (listener, onError) => {
        let stopped=false,timer,previous;
        async function check(){
          try {
            const result=await run("list");
            const next=JSON.stringify(result);
            if(!stopped && previous!==next){previous=next;listener(result);}
          }catch(error){if(!stopped)onError?.(error);}
          if(!stopped) timer=setTimeout(check,5000);
        }
        check();
        return ()=>{stopped=true;clearTimeout(timer);};
      }
    });
  };
  window.oteam = Object.freeze({
    load: () => call("load"),
    save: value => call("save", {value}),
    saveIfUnchanged: value => call("save", {value, guarded:true}),
    setDirty: (dirty, text) => port.postMessage({jsonrpc:"2.0",method:"notifications/oteam/dirty",params:{dirty:!!dirty,text}}),
    table,
    ask: prompt => call("ask",{prompt}),
    tools: Object.freeze({call})
  });
  parent.postMessage("oteam:app-ready", "*", [channel.port2]);
})();
</script>`;
