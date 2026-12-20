const fs = require('node:fs');
const { parseEnv } = require('node:util');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { validateTestDatabaseTarget } = require('./cr001-safety.cjs');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
if (process.env.CR001_RUN_HTTP !== '1') {
    console.error('Set CR001_RUN_HTTP=1 to authorize disposable test database writes.');
    process.exit(1);
}
assert.equal(process.platform, 'win32', 'The local server cleanup requires Windows taskkill');
const root = path.resolve(__dirname, '..');
const e = parseEnv(fs.readFileSync(path.join(root, '.env.test.local'), 'utf8'));
const ref = e.GOSTARTHUB_TEST_PROJECT_REF;
for (const name of ['DATABASE_URL', 'DIRECT_URL', 'CR001_TEST_DATABASE_URL']) {
    validateTestDatabaseTarget(e[name], ref);
}
const claim=JSON.parse(Buffer.from(e.NEXT_PUBLIC_SUPABASE_ANON_KEY.split('.')[1],'base64url'));
assert.ok(e.NEXT_PUBLIC_SUPABASE_URL===`https://${ref}.supabase.co` && claim.ref===ref && claim.role==='anon','Test storage identity check');
console.log('All configured database URLs and Supabase Storage identity match approved test project');
// Use the same verified URL for the app and assertions, including its schema.
const env = {
    ...process.env,
    NODE_ENV: 'development',
    DATABASE_URL: e.CR001_TEST_DATABASE_URL,
    DIRECT_URL: e.DIRECT_URL,
    NEXT_PUBLIC_SUPABASE_URL: e.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: e.NEXT_PUBLIC_SUPABASE_ANON_KEY,
};
const cli = require.resolve('next/dist/bin/next');
const db=new (require(root+'/node_modules/@prisma/client').PrismaClient)({datasources:{db:{url:e.CR001_TEST_DATABASE_URL}}});
const bcrypt=require(root+'/node_modules/bcryptjs');
const base='http://127.0.0.1:31471';
const prefix='cr001-http-'+randomUUID();
const users=[], startups=[];
const delay=ms=>new Promise(r=>setTimeout(r,ms));
let server;
let stage='startup';
const request=(url,options)=>fetch(base+url,{...options,redirect:'error',signal:AbortSignal.timeout(25000)});
async function snapshot(id,startupId){
    const [row, relationships]=await Promise.all([db.mentorshipRequest.findUnique({where:{id},select:{status:true}}),db.mentorshipRelationship.findMany({where:{startupId},select:{status:true}})]);
    return {status:row?.status??null,relationships:relationships.map(x=>x.status)};
}
async function execute(label, fixture, cookies, statuses, before, after){
    stage=label;
    assert.deepEqual(await snapshot(fixture.id,fixture.startupId),before);
    const results=await Promise.all(cookies.map(cookie=>request('/api/mentor/requests/'+fixture.id+'/accept',{method:'POST',headers:{'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},body:'{}'})));
    const codes=results.map(r=>r.status).sort();
    const actual=await snapshot(fixture.id,fixture.startupId);
    console.log(label+' '+JSON.stringify({before,http:codes,after:actual}));
    assert.deepEqual(codes,statuses);
    assert.deepEqual(actual,after);
    for(const r of results) if(r.status===200){const body=await r.json();assert.ok(body.request?.status==='ACCEPTED' && body.relationship?.status==='ACTIVE');}
}
(async()=>{
    try{
        server=spawn(process.execPath,[cli,'dev','--hostname','127.0.0.1','--port','31471'],{cwd:root,env,stdio:['ignore','pipe','pipe']});
        let ready=false;
        server.stdout.on('data',data=>{if(data.toString().includes('Ready in'))ready=true;});
        server.stderr.resume();
        server.on('error', () => { process.exitCode = 1; });
        for(let i=0;i<60&&!ready&&server.exitCode===null;i++)await delay(500);
        assert.ok(ready,'Dev server failed to start');
        const home=await request('/'); console.log('Homepage HTTP '+home.status);assert.equal(home.status,200);
        stage='fixture creation and login';
        const password=randomUUID()+randomUUID();
        const hash=await bcrypt.hash(password,10);
        for(const [alias,role] of [['mentor','MENTOR'],['owner','USER'],['unrelated','USER']]){
            const user=await db.user.create({data:{email:`${prefix}-${alias}@example.invalid`,name:alias,password:hash,role}});
            users.push(user);
            const login=await request('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:user.email,password})});
            console.log('Login '+alias+' HTTP '+login.status);
            assert.equal(login.status,200);
            user.cookie=login.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ');
            assert.ok(user.cookie);
        }
        const [mentor,owner,unrelated]=users;
        const fixtures={};
        for(const [label,initiatedBy,status] of [['mentorAccept','STARTUP','PENDING'],['ownerAccept','MENTOR','PENDING'],['accepted','STARTUP','ACCEPTED'],['rejected','STARTUP','REJECTED'],['concurrent','STARTUP','PENDING'],['denied','STARTUP','PENDING']]){
            const startup=await db.startup.create({data:{title:prefix+'-'+label,description:'CR-001 disposable fictional fixture',category:'Test',stage:'Test',projectType:'Individual',contactLinkedIn:'',contactEmail:'test@example.invalid',teamMembers:'[]',pitchDeck:'',innovatorId:owner.id}});
            startups.push(startup);
            fixtures[label]=await db.mentorshipRequest.create({data:{startupId:startup.id,mentorId:mentor.id,initiatedBy,status}});
            if(status==='ACCEPTED') await db.mentorshipRelationship.create({data:{startupId:startup.id,mentorId:mentor.id,status:'ACTIVE'}});
        }
        const pending={status:'PENDING',relationships:[]}, accepted={status:'ACCEPTED',relationships:['ACTIVE']}, rejected={status:'REJECTED',relationships:[]}, absent={status:null,relationships:[]};
        await execute('TC-001 mentor',fixtures.mentorAccept,[mentor.cookie],[200],pending,accepted);
        await execute('TC-001 owner',fixtures.ownerAccept,[owner.cookie],[200],pending,accepted);
        await execute('TC-003 repeat',fixtures.mentorAccept,[mentor.cookie],[409],accepted,accepted);
        await execute('TC-003 previously accepted',fixtures.accepted,[mentor.cookie],[409],accepted,accepted);
        await execute('TC-003 rejected',fixtures.rejected,[mentor.cookie],[409],rejected,rejected);
        await execute('TC-004 unauthenticated',fixtures.denied,[null],[401],pending,pending);
        await execute('TC-004 unrelated user',fixtures.denied,[unrelated.cookie],[403],pending,pending);
        await execute('TC-005 nonexistent',{id:randomUUID(),startupId:randomUUID()},[mentor.cookie],[404],absent,absent);
        await execute('TC-006 concurrent',fixtures.concurrent,[mentor.cookie,mentor.cookie],[200,409],pending,accepted);
    }catch(error){console.error('Regression failed at '+stage+' ('+(error.code||error.name)+')');process.exitCode=1;}
    finally{
        try{
            const ids=startups.map(x=>x.id);
            await db.$transaction([
                db.startup.deleteMany({where:{id:{in:ids},title:{startsWith:prefix}}}),
                db.user.deleteMany({where:{id:{in:users.map(x=>x.id)},email:{startsWith:prefix}}}),
            ]);
            const remaining=await Promise.all([db.user.count({where:{email:{startsWith:prefix}}}),db.startup.count({where:{title:{startsWith:prefix}}}),db.mentorshipRequest.count({where:{startupId:{in:ids}}}),db.mentorshipRelationship.count({where:{startupId:{in:ids}}})]);
            assert.deepEqual(remaining,[0,0,0,0]);
            console.log('Cleanup verified: 0 users, 0 startups, 0 requests, 0 relationships from this run');
        }catch(error){console.error('Cleanup failed: '+(error.code||error.name));process.exitCode=1;}
        await db.$disconnect();
        if(server?.pid) {
            const stop=spawn('taskkill.exe',['/PID',String(server.pid),'/T','/F'],{stdio:'ignore',windowsHide:true});
            await new Promise(r=>{stop.on('exit',r);stop.on('error',r);});
        }
    }
})();
