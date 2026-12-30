// Lists every API route (method + full path) as JSON, for e2e/security-probe.js. Usage: node e2e/list-routes.js > routes.json
const path=require('path');const B=path.join(__dirname,'..','backend');
try { require.resolve(path.join(B,'node_modules','express')); } catch { require(path.join(B,'tests/helpers/lite-preload.js')); }
const { createFakeSheets } = require(path.join(B,'tests/helpers/fakeSheets'));
const { createDb } = require(path.join(B,'src/db'));
const { createApp } = require(path.join(B,'src/app'));
const { memoryStore } = require(path.join(B,'src/modules/storage/backup.service'));
const db=createDb({client:createFakeSheets({}),authClient:createFakeSheets({})});
const config={isProd:false,corsOrigins:['http://localhost:5500'],jwt:{accessSecret:'x'.repeat(40),refreshSecret:'y'.repeat(40)},auth:{accessTtlSeconds:3600,refreshTtlDays:1,cookieSameSite:null,googleClientId:null,googleAllowedDomains:[]}};
const app=createApp({store:memoryStore(),config,db,logger:{debug(){},info(){},warn(){},error(){}},googleVerify:null});
const out=[];
function dec(l){ let src=l.re.source; if(src==='^\\/?$'||src==='^') return ''; let keys=[...l.keys]; src=src.replace(/^\^/,'').replace(/\\\/\?\$$/,'').replace(/\(\?=\\\/\|\$\)$/,''); src=src.replace(/\(\[\^\/\]\+\)/g,()=>':'+keys.shift()); return src.replace(/\\(.)/g,'$1'); }
function walk(stack,prefix){ for(const l of stack){ const p=prefix+dec(l); if(l.mount){ for(const h of l.handlers) if(h&&h.stack) walk(h.stack,p); } else if(l.method) out.push(l.method.toUpperCase()+' '+p); } }
walk(app.stack,'');
console.log(JSON.stringify([...new Set(out)]));
