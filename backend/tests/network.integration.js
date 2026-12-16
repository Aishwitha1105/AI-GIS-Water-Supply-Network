"use strict";
const assert = require('node:assert/strict');
const { isDeepStrictEqual } = require('node:util');
const crypto = require('node:crypto');
const readline = require('node:readline');
const pool = require('../src/config/db');
const app = require('../src/app');
const runId = crypto.randomUUID();
const emails = ['officer', 'engineer', 'citizen'].map(
    r => `gis-test-${runId}-${r}@example.com`
);
const password = `Test@9a${crypto.randomBytes(18).toString('hex')}`;

const testIdentities = Object.freeze({
    municipality_officer: Object.freeze({
        input: Object.freeze({
            first_name: '  E\u0301lodie  ',
            last_name: '  Garci\u0301a  '
        }),
        expected: Object.freeze({
            first_name: '\u00C9lodie',
            last_name: 'Garc\u00EDa'
        })
    }),

    field_engineer: Object.freeze({
        input: Object.freeze({
            first_name: '  Sita  '
        }),
        expected: Object.freeze({
            first_name: 'Sita',
            last_name: null
        })
    }),

    citizen: Object.freeze({
        input: Object.freeze({
            first_name: 'GIS Test'
        }),
        expected: Object.freeze({
            first_name: 'GIS Test',
            last_name: null
        })
    })
});

let server, base, original, cleanupRequired = false, passed = 0;
const root = '/api/network';
const path = root + '/custom_network_v1';
const counts = {zones:5,nodes:136,pipes:217,pumps:3,tanks:5,sources:3,interzone_connections:7};
async function test(name, fn) { await fn(); console.log(`PASS ${++passed}: ${name}`); }
async function request(method, route, token, body) {
    const headers = {Accept:'application/json'};
    if(token) headers.Authorization = `Bearer ${token}`;
    if(body !== undefined) headers['Content-Type'] = 'application/json';
    const r = await fetch(base + route,{method,headers,body:body === undefined ? undefined : JSON.stringify(body),signal:AbortSignal.timeout(15000),redirect:'error'});
    return {status:r.status,headers:r.headers,body:await r.json()};
}
function success(r, status = 200) {
    if (r.status !== status || r.body.success !== true) {
        console.error("Unexpected API response:", {
            expectedStatus: status,
            actualStatus: r.status,
            errorCode: r.body?.error?.code,
            errorMessage: r.body?.error?.message,
            requestId: r.body?.requestId
        });
    }

    assert.equal(r.status, status);
    assert.equal(r.body.success, true);

    assert.ok(r.body.requestId);

    assert.equal(
        r.headers.get("x-request-id"),
        r.body.requestId
    );

    return r.body.data;
}
function failure(r,status,code) {
    assert.equal(r.status,status); assert.equal(r.body.success,false);
    if(code) assert.equal(r.body.error.code,code);
}
async function baseline() {
    const r = await pool.query(`SELECT current_database() AS db,
    (SELECT count(*)::int FROM auth.users) AS users,
    (SELECT count(*)::int FROM operations.audit_log) AS audits,
    has_table_privilege(current_user,'auth.users','DELETE') AS user_delete,
    has_table_privilege(current_user,'operations.audit_log','DELETE') AS audit_delete`);
    assert.equal(r.rows[0].db,'water_network_db'); assert.equal(r.rows[0].users,1); assert.equal(r.rows[0].audits,0);
    assert.equal(r.rows[0].user_delete,true); assert.equal(r.rows[0].audit_delete,true);
    const a = await pool.query(`
        SELECT
            user_id,
            first_name,
            last_name,
            email,
            role_code,
            active,
            token_version,
            password_hash,
            created_at
        FROM auth.users
        WHERE role_code = 'admin'
          AND active = TRUE
    `);
    assert.equal(a.rowCount,1); assert.equal(String(a.rows[0].user_id),'1'); return a.rows[0];
}
async function readPassword() {
    assert.ok(process.stdin.isTTY,'Interactive terminal required');
    const rl=readline.createInterface({input:process.stdin,output:process.stdout,terminal:true});
    return new Promise(resolve=>{rl.question('Enter administrator password: ',answer=>{rl.close();process.stdout.write('\n');resolve(answer);});rl._writeToOutput=()=>{};});
}
function verifyPublicUser(user, expected) {
    assert.ok(
        user !== null &&
        typeof user === 'object' &&
        !Array.isArray(user),
        'Expected a public user object'
    );

    assert.deepEqual(
        Object.keys(user).sort(),
        [
            'user_id',
            'first_name',
            'last_name',
            'email',
            'role_code',
            'active',
            'created_at'
        ].sort(),
        'Unexpected public user fields'
    );

    assert.ok(
        typeof user.user_id === 'string' &&
        /^[1-9]\d*$/.test(user.user_id),
        'Invalid public user identifier'
    );

    assert.ok(
        user.first_name === expected.first_name,
        'Public first name mismatch'
    );

    assert.ok(
        user.last_name === expected.last_name,
        'Public last name mismatch'
    );

    assert.ok(
        user.email === expected.email,
        'Public email mismatch'
    );

    assert.equal(user.role_code, expected.role_code);
    assert.equal(user.active, true);

    assert.ok(
        typeof user.created_at === 'string' &&
        Number.isFinite(Date.parse(user.created_at)),
        'Invalid account creation timestamp'
    );

    if (expected.user_id !== undefined) {
        assert.equal(
            user.user_id,
            String(expected.user_id)
        );
    }

    if (expected.created_at !== undefined) {
        assert.equal(
            user.created_at,
            expected.created_at
        );
    }
}

async function login(email, pw, role, expected) {
    const d = success(
        await request(
            'POST',
            '/api/auth/login',
            null,
            {
                email,
                password: pw
            }
        )
    );

    verifyPublicUser(d.user, {
        ...expected,
        email,
        role_code: role
    });

    assert.equal(d.token_type, 'Bearer');

    assert.ok(
        typeof d.access_token === 'string' &&
        d.access_token.length > 0,
        'Expected an access token'
    );

    return d.access_token;
}
async function cleanup() {
    const c=await pool.connect();
    try {
        await c.query('BEGIN');
        const r=await c.query('SELECT user_id,role_code FROM auth.users WHERE email=ANY($1::text[]) FOR UPDATE',[emails]);
        for(const row of r.rows){assert.notEqual(String(row.user_id),String(original.user_id));assert.ok(['municipality_officer','field_engineer','citizen'].includes(row.role_code));}
        const ids=r.rows.map(x=>String(x.user_id));
        const a=await c.query("DELETE FROM operations.audit_log WHERE actor_user_id=$1 AND entity_type='user' AND entity_id=ANY($2::text[]) AND action IN ('USER_CREATED','USER_ROLE_CHANGED','USER_DEACTIVATED','USER_ACTIVATED')",[original.user_id,ids]);
        const u=await c.query("DELETE FROM auth.users WHERE user_id=ANY($1::bigint[]) AND email=ANY($2::text[]) AND role_code<>'admin'",[ids,emails]);
        assert.equal(u.rowCount,ids.length);await c.query('COMMIT');console.log(`Cleanup: ${u.rowCount} temporary accounts, ${a.rowCount} audit records`);
    }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
}
async function main(){
    try {
        original=await baseline();console.log('PASS: Database safety checks');
        server=app.listen(0,'127.0.0.1');await new Promise((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});base=`http://127.0.0.1:${server.address().port}`;
        await test('Missing token rejected',async()=>failure(await request('GET',root),401,'AUTHENTICATION_REQUIRED'));
        await test('Invalid token rejected',async()=>failure(await request('GET',root,'invalid-token'),401));
        const admin = await login(
            original.email,
            await readPassword(),
            'admin',
            {
                user_id: original.user_id,
                first_name: original.first_name,
                last_name: original.last_name,
                created_at: new Date(
                    original.created_at
                ).toISOString()
            }
        );
        const get=async(route)=>success(await request('GET',route,admin));
        await test('Network listing',async()=>{const d=await get(root);assert.equal(d.count,1);assert.equal(d.networks[0].network_id,'custom_network_v1');});
        await test('Overview metadata and counts',async()=>{const d=await get(path+'/overview');assert.deepEqual(d.counts,counts);assert.deepEqual(d.node_extent,{min_x:0,min_y:0,max_x:3800,max_y:2900});assert.equal(d.network.srid,0);assert.equal(d.network.coordinate_system,'Local Cartesian metres');assert.equal(d.network.is_synthetic,true);assert.equal(d.network.geographic,false);assert.equal(d.network.live_monitoring,false);});
        const layers={};
        const specs={zones:[null,null],nodes:['stored_node','Point'],pipes:['stored_pipe','LineString'],pumps:['derived_straight_connection','LineString'],tanks:['associated_node','Point'],sources:['associated_reservoir','Point'],interzone_connections:['associated_pipe','LineString']};
        for(const [key,[source,type]] of Object.entries(specs)) await test('Layer '+key,async()=>{const d=await get(path+'/'+key.replaceAll('_','-'));assert.equal(d.count,counts[key]);assert.equal(d.records.length,d.count);assert.equal(d.geometry_source,source);for(const row of d.records){if(type){assert.equal(row.geometry.type,type);const points=type==='Point'?[row.geometry.coordinates]:row.geometry.coordinates;assert.ok(points.length>=(type==='Point'?1:2));for(const p of points){assert.equal(p.length,2);assert.ok(p.every(Number.isFinite));}}else assert.equal(row.geometry,undefined);}layers[key]={count:d.count,geometry_source:d.geometry_source,records:d.records};});
        await test('Combined map matches individual layers',async()=>assert.deepEqual((await get(path+'/map')).layers,layers));
        for(const [key,field,values] of [['pipes','pipe_class',{interzone:7,local:80,primary:40,secondary:80,tank_connection:5,transmission:5}],['nodes','node_type',{consumer:125,supply:3,reservoir:3,tank:5}]]) for(const [value,n] of Object.entries(values)) await test('Filter '+value,async()=>{const d=await get(`${path}/${key}?${field}=${value}`);assert.equal(d.count,n);assert.deepEqual(d.records,layers[key].records.filter(x=>x[field]===value));});
        for(const z of ['A','B','C','D','E']) await test('Zone and combined filters '+z,async()=>{for(const key of ['zones','nodes','pipes','tanks']) assert.deepEqual((await get(`${path}/${key}?zone_id=${z}`)).records,layers[key].records.filter(x=>x.zone_id===z));assert.deepEqual((await get(`${path}/pipes?zone_id=${z}&pipe_class=local`)).records,layers.pipes.records.filter(x=>x.zone_id===z&&x.pipe_class==='local'));});
        for(const [route,status,code] of [[root+'/nonexistent_test_network/overview',404,'NETWORK_NOT_FOUND'],[root+'/bad%2Fid/overview',400,'INVALID_NETWORK_IDENTIFIER'],[path+'/pipes?pipe_class=unknown',400,'INVALID_NETWORK_FILTER'],[path+'/nodes?node_type=unknown',400,'INVALID_NETWORK_FILTER'],[path+'/nodes?unknown=value',400,'UNEXPECTED_FIELDS'],[path+'/nodes?zone_id=A&zone_id=B',400,'INVALID_NETWORK_IDENTIFIER'],[path+'/pumps?zone_id=A',400,'UNEXPECTED_FIELDS']]) await test('Reject '+route,async()=>failure(await request('GET',route,admin),status,code));
        for(const method of ['POST','PUT','PATCH','DELETE']) await test('Read-only route rejects '+method,async()=>failure(await request(method,path+'/pipes',admin),404));
        cleanupRequired = true;

        const tokens = [];
        const ids = [];
        const accounts = [];

        for (
            const [i, role] of [
                'municipality_officer',
                'field_engineer',
                'citizen'
            ].entries()
        ) {
            await test(
                'Create and authenticate temporary ' + role,
                async () => {
                    const identity = testIdentities[role];

                    const body = {
                        ...identity.input,
                        email: emails[i],
                        password
                    };

                    const r = role === 'citizen'
                        ? await request(
                            'POST',
                            '/api/auth/register',
                            null,
                            body
                        )
                        : await request(
                            'POST',
                            '/api/admin/users',
                            admin,
                            {
                                ...body,
                                role_code: role
                            }
                        );

                    const d = success(r, 201);

                    verifyPublicUser(d.user, {
                        ...identity.expected,
                        email: emails[i],
                        role_code: role
                    });

                    ids[i] = d.user.user_id;
                    accounts[i] = d.user;

                    tokens[i] = await login(
                        emails[i],
                        password,
                        role,
                        {
                            ...identity.expected,
                            user_id: ids[i],
                            created_at: d.user.created_at
                        }
                    );

                    const profile = success(
                        await request(
                            'GET',
                            '/api/auth/me',
                            tokens[i]
                        )
                    );

                    verifyPublicUser(profile.user, {
                        ...identity.expected,
                        user_id: ids[i],
                        email: emails[i],
                        role_code: role,
                        created_at: d.user.created_at
                    });
                }
            );
        }
        for(const i of [0,1]) await test('Staff GIS access '+i,async()=>{assert.equal(success(await request('GET',path+'/nodes',tokens[i])).count,136);});
        await test('Citizen denied all GIS endpoints',async()=>{for(const route of [root,path+'/overview',path+'/map',...Object.keys(counts).map(k=>path+'/'+k.replaceAll('_','-'))])failure(await request('GET',route,tokens[2]),403,'ACCESS_DENIED');});
        await test(
            'Revoked officer token rejected',
            async () => {
                const changed = success(
                    await request(
                        'PATCH',
                        `/api/admin/users/${ids[0]}/role`,
                        admin,
                        {
                            role_code: 'field_engineer'
                        }
                    )
                );

                assert.equal(changed.changed, true);

                verifyPublicUser(changed.user, {
                    ...testIdentities.municipality_officer.expected,
                    user_id: ids[0],
                    email: emails[0],
                    role_code: 'field_engineer',
                    created_at: accounts[0].created_at
                });

                failure(
                    await request(
                        'GET',
                        root,
                        tokens[0]
                    ),
                    401,
                    'TOKEN_REVOKED'
                );
            }
        );
        await test('Shared per-user GIS rate limit',async()=>{let previous;for(let i=0;i<=120;i++){const r=await request('GET',i%2?path+'/zones':root,tokens[1]);assert.equal(r.headers.get('ratelimit-limit'),'120');const remaining=Number(r.headers.get('ratelimit-remaining'));assert.ok(r.headers.has('ratelimit-remaining'));assert.ok(Number(r.headers.get('ratelimit-reset'))>0);if(r.status===429){failure(r,429,'RATE_LIMIT_EXCEEDED');assert.equal(previous,0);assert.equal(remaining,0);assert.ok(Number(r.headers.get('retry-after'))>0);return;}success(r);if(previous!==undefined)assert.equal(remaining,previous-1);previous=remaining;}assert.fail('Rate limit not reached within one window');});
        await test('Other user bucket unaffected',async()=>success(await request('GET',root,admin)));
        assert.equal(
            passed,
            47,
            'Unexpected GIS integration test count'
        );
    }catch(e){console.error('FAIL:',e.name,e.code||'',e.stack?.split('\n').slice(1,4).join('\n'));process.exitCode=1;}
    finally {
        try {
            if (server) {
                await new Promise(
                    resolve => server.close(resolve)
                );
            }

            if (cleanupRequired) {
                await cleanup();
            }

            if (original) {
                const finalAdministrator =
                    await baseline();

                assert.ok(
                    isDeepStrictEqual(
                        finalAdministrator,
                        original
                    ),
                    'Original administrator account state changed'
                );

                console.log(
                    'PASS: Original administrator unchanged'
                );
            }
        } catch (e) {
            console.error(
                'Cleanup/final verification failed:',
                e.name,
                e.code || '',
                'Run ID:',
                runId
            );

            process.exitCode = 1;
        } finally {
            await pool.end();
        }
    }
    console.log('Tests passed:',passed);if(!process.exitCode)console.log('PASS: GIS integration suite completed');
}
main();
