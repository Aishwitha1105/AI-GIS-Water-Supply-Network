"use strict";
const assert = require('node:assert/strict');
const { isDeepStrictEqual } = require('node:util');
const crypto = require('node:crypto');
const readline = require('node:readline');
const pool = require('../src/config/db');
const app = require('../src/app');
const runId = crypto.randomUUID();
const emails = ['officer', 'engineer', 'citizen'].map(
r => `regional-test-${runId}-${r}@example.com`);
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
const root = '/api/regional';

const endpoints = Object.freeze([
    root + '/districts',
    root + '/boundaries',
    root + '/overview?district_name=Hyderabad',
    root + '/availability?district_name=Hyderabad',
    root + '/stations'
]);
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
       await test(
    'All regional endpoints reject missing tokens',
    async () => {
        for (const route of endpoints) {
            const response = await request('GET', route);

            failure(
                response,
                401,
                'AUTHENTICATION_REQUIRED'
            );

            assert.equal(
                response.headers.get('www-authenticate'),
                'Bearer'
            );
        }
    }
);

await test(
    'All regional endpoints reject invalid tokens',
    async () => {
        for (const route of endpoints) {
            failure(
                await request(
                    'GET',
                    route,
                    'invalid-token'
                ),
                401
            );
        }
    }
);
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
        
const get = async route => success(
    await request('GET', route, admin)
);

let districtList;
let boundaries;
let stationList;

await test('Administrator retrieves district catalogue', async () => {
    districtList = await get(root + '/districts');

    assert.equal(districtList.count, 33);
    assert.equal(districtList.districts.length, 33);
    assert.equal(districtList.boundary_count, 32);
    assert.equal(districtList.missing_boundary_count, 1);
    assert.equal(districtList.metadata.srid, 4326);
    assert.equal(districtList.metadata.geographic, true);
    assert.equal(districtList.metadata.live_monitoring, false);
});

await test('Administrator retrieves geographical boundaries', async () => {
    boundaries = await get(root + '/boundaries');

    assert.equal(boundaries.count, 32);

    assert.equal(
        boundaries.feature_collection.type,
        'FeatureCollection'
    );

    assert.equal(
        boundaries.feature_collection.features.length,
        32
    );

    assert.deepEqual(
        boundaries.missing_districts,
        ['Bhadradri Kothagudem']
    );

    for (const feature of
        boundaries.feature_collection.features) {

        assert.equal(feature.type, 'Feature');
        assert.equal(feature.geometry.type, 'MultiPolygon');

        assert.equal(
            feature.properties.boundary_license,
            'ODbL 1.0'
        );

        assert.equal(
            feature.properties.boundary_reference_year,
            2021
        );

        assert.ok(feature.properties.source);
    }
});

await test('Administrator retrieves water resource stations', async () => {
    stationList = await get(root + '/stations');

    assert.equal(stationList.count, 5);

    for (const station of stationList.stations) {
        assert.equal(station.is_synthetic, false);
        assert.equal(station.has_valid_coordinates, true);
        assert.equal(station.geometry.type, 'Point');

        assert.deepEqual(
            station.geometry.coordinates,
            [station.longitude, station.latitude]
        );
    }
});

await test('District-specific overview returns actual observations', async () => {
    const result = await get(
        root + '/overview?district_name=Hyderabad'
    );

    assert.equal(
        result.district.district_name,
        'Hyderabad'
    );

    assert.equal(result.district.has_boundary, true);

    assert.ok(result.latest_groundwater_observation);
    assert.ok(result.latest_climate_observation);

    assert.equal(
        result.limitations.physical_control_enabled,
        false
    );
});

await test('Missing-boundary district remains accessible', async () => {
    const result = await get(
        root + '/overview?district_name=' +
        encodeURIComponent('Bhadradri Kothagudem')
    );

    assert.equal(
        result.district.district_name,
        'Bhadradri Kothagudem'
    );

    assert.equal(result.district.has_boundary, false);
    assert.equal(result.district.boundary_id, null);

    assert.ok(result.latest_groundwater_observation);

    assert.equal(
        result.latest_climate_observation,
        null
    );
});

await test('District dataset availability is returned', async () => {
    const result = await get(
        root + '/availability?district_name=Hyderabad'
    );

    assert.equal(result.district_name, 'Hyderabad');
    assert.equal(result.datasets.length, 8);

    for (const dataset of result.datasets) {
        assert.equal(
            dataset.available,
            dataset.record_count > 0
        );
    }

    const prediction = result.datasets.find(
        item => item.dataset === 'groundwater_predictions'
    );

    assert.ok(prediction);

    assert.equal(
        prediction.data_mode,
        'RETROSPECTIVE_FORECAST_EVALUATION'
    );
});

for (const [district, expected] of [
    ['Nirmal', 2],
    ['Karimnagar', 2],
    ['Nizamabad', 1],
    ['Hyderabad', 0]
]) {
    await test(
        'Station filtering: ' + district,
        async () => {
            const result = await get(
                root + '/stations?district_name=' +
                encodeURIComponent(district)
            );

            assert.equal(result.count, expected);

            for (const station of result.stations) {
                assert.equal(
                    station.district.trim().toLowerCase(),
                    district.toLowerCase()
                );
            }
        }
    );
}

for (const [route, status, code] of [
    [
        '/overview?district_name=Unknown%20District',
        404,
        'DISTRICT_NOT_FOUND'
    ],
    [
        '/availability?district_name=Unknown%20District',
        404,
        'DISTRICT_NOT_FOUND'
    ],
    [
        '/stations?district_name=Unknown%20District',
        404,
        'DISTRICT_NOT_FOUND'
    ],
    [
        '/overview',
        400,
        'INVALID_REGIONAL_QUERY'
    ],
    [
        '/availability',
        400,
        'INVALID_REGIONAL_QUERY'
    ],
    [
        '/overview?district_name=Hyderabad&district_name=Nirmal',
        400,
        'INVALID_REGIONAL_QUERY'
    ],
    [
        '/districts?district_name=Hyderabad',
        400,
        'INVALID_REGIONAL_QUERY'
    ],
    [
        '/boundaries?unexpected=value',
        400,
        'INVALID_REGIONAL_QUERY'
    ],
    [
        '/overview?district_name=' +
        encodeURIComponent("' OR 1=1"),
        400,
        'INVALID_REGIONAL_QUERY'
    ]
]) {
    await test(
        'Reject invalid regional request: ' + route,
        async () => {
            failure(
                await request(
                    'GET',
                    root + route,
                    admin
                ),
                status,
                code
            );
        }
    );
}

for (const method of [
    'POST',
    'PUT',
    'PATCH',
    'DELETE'
]) {
    await test(
        'Regional read-only route rejects ' + method,
        async () => {
            failure(
                await request(
                    method,
                    root + '/districts',
                    admin
                ),
                404
            );
        }
    );
}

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
       
for (const [index, role] of [
    [0, 'municipality_officer'],
    [1, 'field_engineer']
]) {
    await test(
        role + ' can access all regional endpoints',
        async () => {
            for (const route of endpoints) {
                const result = success(
                    await request(
                        'GET',
                        route,
                        tokens[index]
                    )
                );

                assert.equal(result.metadata.srid, 4326);
                assert.equal(result.metadata.geographic, true);
            }
        }
    );
}

await test(
    'Citizen denied all regional endpoints',
    async () => {
        for (const route of endpoints) {
            failure(
                await request(
                    'GET',
                    route,
                    tokens[2]
                ),
                403,
                'ACCESS_DENIED'
            );
        }
    }
);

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
    root + '/districts',
    tokens[0]
),
                    401,
                    'TOKEN_REVOKED'
                );
            }
        );
        
await test(
    'Regional and infrastructure APIs share a per-user rate limit',
    async () => {
        let previous;

        for (let i = 0; i <= 120; i++) {
            const route = i % 2
                ? root + '/districts'
                : '/api/network';

            const response = await request(
                'GET',
                route,
                tokens[1]
            );

            assert.equal(
                response.headers.get('ratelimit-limit'),
                '120'
            );

            assert.ok(
                response.headers.has('ratelimit-remaining')
            );

            const remaining = Number(
                response.headers.get('ratelimit-remaining')
            );

            assert.ok(Number.isInteger(remaining));
            assert.ok(remaining >= 0);

            assert.ok(
                Number(
                    response.headers.get('ratelimit-reset')
                ) > 0
            );

            if (response.status === 429) {
                failure(
                    response,
                    429,
                    'RATE_LIMIT_EXCEEDED'
                );

                assert.equal(previous, 0);
                assert.equal(remaining, 0);

                assert.ok(
                    Number(
                        response.headers.get('retry-after')
                    ) > 0
                );

                return;
            }

            success(response);

            if (previous !== undefined) {
                assert.equal(remaining, previous - 1);
            }

            previous = remaining;
        }

        assert.fail(
            'Shared rate limit was not reached'
        );
    }
);

await test(
    'Other user rate limit bucket remains unaffected',
    async () => {
        const result = success(
            await request(
                'GET',
                root + '/districts',
                admin
            )
        );

        assert.equal(result.count, 33);
    }
);

assert.equal(
    passed,
    34,
    'Unexpected regional HTTP integration test count'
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
    console.log('Tests passed:',passed);if(!process.exitCode)console.log('PASS: Regional HTTP integration suite completed');
}
main();
