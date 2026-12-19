'use strict';
// Generate the English UI from the Persian source templates. The generated
// pages share the original API, authentication and ticket storage.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const read = p => fs.readFileSync(path.join(root,p),'utf8');
const dict = require('../locales/ui.en.json');
const values = ['شبکه و اینترنت','سخت‌افزار و چاپگر','نرم‌افزار و ایمیل','حساب کاربری و دسترسی','دوربین و امنیت','سایر','عادی','مهم','فوری','ثبت شده','در حال بررسی','پاسخ داده شد','بسته شده'];
const fields = Object.fromEntries(values.map(v=>[v,dict[v]]));
const check = process.argv.includes('--check');
function write(rel, content) {
    const dest=path.join(root,rel);
    if(check) {
        if(!fs.existsSync(dest)||fs.readFileSync(dest,'utf8').replace(/\r\n/g,'\n')!==content) throw new Error('Generated English file out of date: '+rel);
    } else {
        fs.mkdirSync(path.dirname(dest),{recursive:true});
        fs.writeFileSync(dest,content);
    }
}
function translate(input, name) {
    let source=input.replace(/\r\n/g,'\n').replace(/<!--[\s\S]*?-->/g,'').replace(/^\s*\/\/[^\n]*$/gm,'');
    // Keep the API enums in option values, filter arguments and JS comparisons.
    // These are protocol values, not user-facing English text.
    const placeholders=[];
    const keep=s=>{const token='__HD_ENUM_'+placeholders.length+'__'; placeholders.push(s);return token;};
    source=source.replace(/value="([^"]+)"/g,(m,v)=>values.includes(v)?keep(m):m);
    source=source.replace(/'([^'\n]*)'/g,(m,v)=>values.includes(v)?keep(m):m);
    source=source.replace(/[^<>'"`$\n{}\\]+/g,m=>{
        const trimmed=m.trim();
        if(!/[\u0600-\u06ff]/u.test(trimmed))return m;
        if(!Object.hasOwn(dict,trimmed))throw new Error(name+': missing translation '+JSON.stringify(trimmed));
        return m.replace(trimmed,dict[trimmed]);
    });
    source=source.replace(/__HD_ENUM_(\d+)__/g,(_,n)=>placeholders[Number(n)]);
    // Logical direction/layout differences. Keep password control on the right.
    if(name!=='login.html') {
        const mirror=classes=>classes.replace(/\b(pl|pr|ml|mr|left|right|text-right|text-left)(?=-|\b)/g,m=>({pl:'pr',pr:'pl',ml:'mr',mr:'ml',left:'right',right:'left','text-right':'text-left','text-left':'text-right'}[m]));
        source=source.replace(/class="([^"]*)"/g,(_,classes)=>'class="'+mirror(classes)+'"')
            .replace(/className = '([^']*)'/g,(_,classes)=>"className = '"+mirror(classes)+"'");
        // The global replacements above also see prose; restore the known
        // directional description for the English administrator layout.
        source=source.replace('queue on the right to view','queue on the left to view');
    }
    source=source.replaceAll('M15 19l-7-7 7-7','M9 5l7 7-7 7');
    // All localized API requests use an explicit language query parameter;
    // no mutation to data, cookies or authorization.
    source=source.replace(/\bfetch\(/g,'localizedFetch(');
    // Translate controlled enums only at the presentation boundary.
    source=source.replace(/escapeHtml\((t|ticket)\.(priority|status|category)( \|\| 'سایر')?\)/g,(_,v,field,fallback)=>'escapeHtml(englishLabel('+v+'.'+field+(fallback||'')+'))')
      .replace(/escapeHtml\(item\.category\)/g,'escapeHtml(englishLabel(item.category))')
      .replace(/statusEl\.textContent = (current|ticket)\.status;/g,'statusEl.textContent = englishLabel($1.status);')
      .replace("document.getElementById('ws-category').textContent = ticket.category || 'سایر';","document.getElementById('ws-category').textContent = englishLabel(ticket.category || 'سایر');")
      .replaceAll('${newTicket.priority}','${englishLabel(newTicket.priority)}')
      .replaceAll('${newStatus}','${englishLabel(newStatus)}')
      .replaceAll('item.category.toLowerCase().includes(query)','englishLabel(item.category).toLowerCase().includes(query)')
      .replaceAll('item.answer, item.category,','item.answer, englishLabel(item.category),')
      .replaceAll('escapeHtml(t.date)','escapeHtml(englishDate(t))')
      .replaceAll('textContent = ticket.date;','textContent = englishDate(ticket);')
      .replaceAll("escapeHtml(m.time || '')","escapeHtml(englishTime(m))")
      // Polish the two interpolated notification/confirmation sentences.
      .replace('was assigned to “${agentName}”', 'Saved by “${agentName}”')
      .replace('permanently delete ticket ${selectedTicketId} ?', 'permanently delete ticket ${selectedTicketId}?')
      .replace('permanently delete ticket ${currentTicketId} ?', 'permanently delete ticket ${currentTicketId}?');
    // Only headings and generated UI copy are translated. Names, ticket
    // descriptions, attachments and messages remain untouched.
    return source.replace(/[ \t]+$/gm, '');
}
const pageNames=['login.html','index.html','admin.html','faq.html'];
for (const name of pageNames) {
    let page=translate(read('public/'+name),name);
    page=page.replace('<html lang="fa" dir="rtl">','<html lang="en" dir="ltr">')
       .replace('href="/manifest.json"','href="/en/manifest.json"')
       .replace('src="/js/pwa.js"','src="/en/pwa.js"')
       .replace('src="/js/faq-data.js"','src="/en/faq-data.js"')
       .replace('src="auth.js"','src="/en/auth.js"')
       .replace('</head>','    <link href="/en/english.css" rel="stylesheet" />\n</head>')
       .replace('href="/en/'+name+'" hreflang="en" lang="en"','href="/'+name+'" hreflang="fa" lang="fa"')
       .replace('aria-label="Switch to English">English</a>','aria-label="Switch to Persian">فارسی</a>');
    page=page.replace('<!DOCTYPE html>','<!DOCTYPE html>\n<!-- Generated by npm run build:english; edit the Persian template and locales instead. -->');
    // Validate the generated inline scripts as part of the build.
    for(const m of page.matchAll(/<script>([\s\S]*?)<\/script>/g))new vm.Script(m[1],{filename:name});
    write('locales/en/'+name,page);
}
const helpers=`// Generated English presentation helpers; stored ticket values stay unchanged.
const englishLabels = Object.freeze(${JSON.stringify(fields)});
function englishLabel(value) {
    return Object.hasOwn(englishLabels, value) ? englishLabels[value] : String(value ?? '');
}
function englishLegacy(value) {
    return String(value ?? '').replace(/[۰-۹]/g, c => String(c.charCodeAt(0)-0x06f0)).replace(/[٠-٩]/g, c => String(c.charCodeAt(0)-0x0660));
}
function englishDate(ticket) {
    const date = ticket.createdAt && new Date(ticket.createdAt);
    return date && !Number.isNaN(date.getTime()) ? date.toLocaleDateString('en-GB') : englishLegacy(ticket.date);
}
function englishTime(message) {
    const date = message.createdAt && new Date(message.createdAt);
    return date && !Number.isNaN(date.getTime()) ? date.toLocaleTimeString('en-GB', {hour:'2-digit', minute:'2-digit'}) : englishLegacy(message.time);
}
function localizedFetch(input, init) {
    if(typeof input === 'string' && input.startsWith('/api/')) {
        const url = new URL(input, location.origin);
        url.searchParams.set('lang', 'en');
        return fetch(url.href, init);
    }
    return fetch(input, init);
}
`;
const auth=helpers+translate(read('public/auth.js'),'auth.js');
new vm.Script(auth);
write('public/en/auth.js',auth);
const pwa=translate(read('public/js/pwa.js'),'pwa.js');
new vm.Script(pwa);
write('public/en/pwa.js',pwa);
const context={window:{}};
vm.runInNewContext(read('public/js/faq-data.js'),context);
const translations=require('../locales/faq.en.json');
if(translations.length!==context.window.FAQ_DATA.length)throw Error('English FAQ translation count mismatch');
const faq=context.window.FAQ_DATA.map((v,i)=>({...translations[i],category:v.category}));
write('public/en/faq-data.js','// Generated English FAQ; category keys remain shared with the API.\nwindow.FAQ_DATA = '+JSON.stringify(faq,null,2)+';\n');
const manifest=JSON.parse(read('public/manifest.json'));
Object.assign(manifest,{description:'Self-hosted IT helpdesk and ticketing system',start_url:'/en/login.html',id:'/login.html',dir:'ltr',lang:'en'});
write('public/en/manifest.json',JSON.stringify(manifest,null,2)+'\n');
console.log(check?'English generated files verified.':'English UI generated.');
