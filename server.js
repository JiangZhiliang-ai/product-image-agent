import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const root = path.dirname(fileURLToPath(import.meta.url));
for (const line of (fs.existsSync(path.join(root, '.env')) ? fs.readFileSync(path.join(root, '.env'), 'utf8') : '').split(/\r?\n/)) {
  const match = line.match(/^\s*([A-Z0-9_]+)=(.*)\s*$/);
  if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
}
const DIFY_URL = process.env.DIFY_BASE_URL || 'https://api.dify.ai/v1';
let DIFY_KEY = process.env.DIFY_API_KEY || '';
if (!DIFY_KEY && process.platform === 'darwin') {
  try { DIFY_KEY = execFileSync('/usr/bin/security', ['find-generic-password', '-a', 'DIFY_API_KEY', '-s', 'product-image-agent-backend', '-w'], { encoding:'utf8' }).trim(); } catch {}
}
const mime = { '.html':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.svg':'image/svg+xml' };

function json(res, status, data) { res.writeHead(status, { 'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store' }); res.end(JSON.stringify(data)); }
function readBody(req, limit=4_500_000) { return new Promise((resolve,reject)=>{const chunks=[];let n=0;req.on('data',c=>{n+=c.length;if(n>limit){reject(Object.assign(new Error('图片压缩后仍超过 3 MB'),{status:413}));req.destroy();}else chunks.push(c);});req.on('end',()=>resolve(Buffer.concat(chunks)));req.on('error',reject);}); }
function parseMultipart(buffer, boundary) {
  const marker = Buffer.from(`--${boundary}`); let pos=0; const fields={};
  while ((pos=buffer.indexOf(marker,pos))>=0) {
    pos += marker.length; if (buffer[pos]===45) break; if (buffer[pos]===13) pos+=2;
    const headEnd=buffer.indexOf(Buffer.from('\r\n\r\n'),pos); if(headEnd<0) break;
    const headers=buffer.subarray(pos,headEnd).toString('utf8'); const bodyStart=headEnd+4;
    let end=buffer.indexOf(Buffer.concat([Buffer.from('\r\n'),marker]),bodyStart); if(end<0) break;
    const disposition=headers.match(/content-disposition:\s*form-data;([^\r\n]+)/i)?.[1]||'';
    const name=disposition.match(/name="([^"]+)"/i)?.[1]; const filename=disposition.match(/filename="([^"]*)"/i)?.[1];
    const contentType=headers.match(/content-type:\s*([^\r\n]+)/i)?.[1]?.trim()||'application/octet-stream';
    if(name) fields[name] = filename!==undefined ? {name:filename,type:contentType,data:buffer.subarray(bodyStart,end)} : buffer.subarray(bodyStart,end).toString('utf8');
    pos=end+2;
  }
  return fields;
}
async function dify(pathname, options={}) { return fetch(`${DIFY_URL}${pathname}`, { ...options, headers:{ Authorization:`Bearer ${DIFY_KEY}`, ...(options.headers||{}) } }); }

const server=http.createServer(async(req,res)=>{
  try {
    const url=new URL(req.url,'http://localhost');
    if(req.method==='GET' && url.pathname==='/api/health') return json(res,200,{ok:true,configured:Boolean(DIFY_KEY)});
    if(req.method==='GET' && url.pathname==='/api/parameters') {
      if(!DIFY_KEY) return json(res,503,{error:'尚未配置服务端 Dify API Key'});
      const upstream=await dify('/parameters'); const data=await upstream.json(); return json(res,upstream.status,data);
    }
    if(req.method==='GET' && url.pathname==='/api/download') {
      const target=new URL(url.searchParams.get('url')||'');
      if(target.protocol!=='https:'||target.hostname!=='upload.dify.ai'||!target.pathname.startsWith('/files/tools/')) return json(res,400,{error:'不支持的图片地址'});
      const upstream=await fetch(target,{signal:AbortSignal.timeout(30000),headers:{'User-Agent':'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0 Safari/537.36','Accept':'image/avif,image/webp,image/apng,image/*,*/*;q=0.8'}});
      if(!upstream.ok) return json(res,upstream.status,{error:'图片下载失败，请重新生成'});
      const ext=path.extname(target.pathname).replace(/[^.a-z0-9]/gi,'')||'.png';
      res.writeHead(200,{'Content-Type':upstream.headers.get('content-type')||'image/png','Content-Disposition':`attachment; filename*=UTF-8''${encodeURIComponent(`商品场景图${ext}`)}`,'Cache-Control':'no-store'});
      res.end(Buffer.from(await upstream.arrayBuffer())); return;
    }
    if(req.method==='POST' && url.pathname==='/api/generate') {
      if(!DIFY_KEY) return json(res,503,{error:'尚未配置服务端 Dify API Key'});
      const ct=req.headers['content-type']||''; const boundary=ct.match(/boundary=(?:"([^"]+)"|([^;]+))/i); if(!boundary) return json(res,400,{error:'请上传商品图片'});
      const fields=parseMultipart(await readBody(req),boundary[1]||boundary[2]); const photo=fields.image;
      if(!photo?.data?.length) return json(res,400,{error:'请先选择商品图片'});
      if(photo.data.length>3*1024*1024) return json(res,413,{error:'图片超过 3 MB，请重新选择或压缩'});
      const ratio=String(fields.ratio||'1:1'); const scene=String(fields.scene||'两种都要'); const count=Math.max(1,Math.min(4,Number(fields.count)||2));
      const user=`product-agent-${randomUUID()}`;
      const uploadForm=new FormData(); uploadForm.append('file',new Blob([photo.data],{type:photo.type}),photo.name||'product.jpg'); uploadForm.append('user',user);
      const uploaded=await dify('/files/upload',{method:'POST',body:uploadForm}); const fileData=await uploaded.json();
      if(!uploaded.ok) return json(res,uploaded.status,{error:fileData.message||fileData.code||'Dify 图片上传失败'});
      const inputs={ product_image:{transfer_method:'local_file',upload_file_id:fileData.id,type:'image'}, ratio, scene, count };
      const views=count===1?'选择一个最能展示商品的独特机位。':scene==='两种都要'?`第1张为无人物的商品英雄展示图，正面或45度机位；第2张为人物手持或操作商品的互动图，改用侧面或肩后视角${count>2?'；第3张为俯拍或关键细节；第4张为另一种人物动作和环境':''}。`:scene==='纯商品展示场景'?`第1张正面或45度英雄视角；第2张侧面或反向45度视角；第3张俯拍或关键细节特写；第4张换远近景构图并更换背景布景。所有画面都不出现人物。`:`第1张手部正在操作商品；第2张从使用者肩后观察商品；第3张换成侧面人物姿势；第4张采用不同环境与动作。每张都要体现人和商品的交互。`;
      const payload={inputs,query:`请根据上传的商品图生成${count}张彼此明显不同的商品场景图片。尺寸比例：${ratio}。场景类型：${scene}。保留商品本体特征、包装文字和品牌标识，生成可用于电商的高质量图片。${views}每张必须是独立的新图，改变相机机位、商品朝向、构图和背景，不要只改变色调、裁切或道具。禁止重复使用、重复引用或重复返回同一个图片文件。`,response_mode:'streaming',user,files:[{type:'image',transfer_method:'local_file',upload_file_id:fileData.id}]};
      const upstream=await dify('/chat-messages',{method:'POST',headers:{'Content-Type':'application/json','Accept':'text/event-stream'},body:JSON.stringify(payload)});
      if(!upstream.ok){const message=await upstream.text();return json(res,upstream.status,{error:`Dify 生成请求失败（${upstream.status}）：${message.slice(0,700)}`});}
      res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-cache, no-transform','Connection':'keep-alive','X-Accel-Buffering':'no'});
      const reader=upstream.body.getReader(); const decoder=new TextDecoder();
      try { while(true){const {value,done}=await reader.read();if(done)break;res.write(decoder.decode(value,{stream:true}));} } finally { res.end(); }
      return;
    }
    const requested=decodeURIComponent(url.pathname==='/'?'index.html':url.pathname.slice(1)); const file=path.resolve(root,requested);
    if(!file.startsWith(root+path.sep) && file!==root) return json(res,403,{error:'Forbidden'});
    if(!fs.existsSync(file)||!fs.statSync(file).isFile()) return json(res,404,{error:'Not found'});
    res.writeHead(200,{'Content-Type':mime[path.extname(file)]||'application/octet-stream','Cache-Control':'no-store'}); fs.createReadStream(file).pipe(res);
  } catch(error) { if(!res.headersSent) json(res,error.status||500,{error:error.message||'服务器请求失败'}); else res.end(); }
});
const port=Number(process.env.PORT||4173); server.listen(port,'127.0.0.1',()=>console.log(`商品图 Agent 已启动：http://127.0.0.1:${port}`));
