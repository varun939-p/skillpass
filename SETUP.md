# SkillPass — setup and demo

## Prerequisites

- Docker Desktop (or Docker Engine with Compose v2)
- Node.js 20+ and npm (only needed to run the tests and the demo commands below)
- Free ports: 4001–4005, 5173, 5433 (Postgres), 6379 (Redis)

## Start everything from a fresh clone

```bash
git clone https://github.com/varun939-p/skillpass.git
cd skillpass
docker compose up --build        # add -d to run in the background
```

Postgres and Redis start first; every service waits until both are healthy, runs its database migrations and
seeds its demo data. Check: `curl localhost:4001/health` … `curl localhost:4005/health`.
Open the frontend at http://localhost:5173.

Reset all data: `docker compose down -v` (the init script only creates the databases on an empty volume).

## Demo users and keys

| Who | Log in with (`POST :4001/auth/demo-login {"userId": …}`) |
|---|---|
| Training centre (Hyderabad, centre HYD-C01) | `centre-hyd-1` |
| District officers, Hyderabad | `officer-hyd-1`, `officer-hyd-2` |
| District officer, Warangal (gets 403 on Hyderabad batches) | `officer-wgl-1` |
| State office | `state-1` |

Courses: `WELD-101` Welding Technician and `ELEC-101` Electrician Assistant, both with rule v1
(75% attendance, 40 marks). Partner API keys (header `x-api-key` on `POST :4004/partner/verify`):
`demo-acme-api-key-0001` (5000 numbers/minute) and `demo-globex-api-key-0001` (100/minute).
All of these are also printed in the service logs at startup.

## Run the tests

The tests use the Docker Postgres (port 5433) and Redis, in separate test databases.

```bash
npm install
docker compose up -d postgres redis
npm test -w services/workflow
npm test -w services/certificate
npm test -w services/verification
npm test -w services/notification
npm run typecheck
```

## Copy-paste demo of the full flow (bash / Git Bash)

```bash
json() { node -pe "const d=JSON.parse(require('fs').readFileSync(0,'utf8')); $1"; }
login() { curl -s -X POST localhost:4001/auth/demo-login -H 'content-type: application/json' -d "{\"userId\":\"$1\"}" | json d.token; }
CENTRE=$(login centre-hyd-1); O1=$(login officer-hyd-1); O2=$(login officer-hyd-2); STATE=$(login state-1)

# 1. Centre: create a batch for the first course, upload candidates (random phones so you can re-run), submit
COURSE=$(curl -s localhost:4001/courses -H "authorization: Bearer $CENTRE" | json 'd[0].id')
BATCH=$(curl -s -X POST localhost:4001/batches -H "authorization: Bearer $CENTRE" \
  -H 'content-type: application/json' -d "{\"courseId\":\"$COURSE\"}" | json d.id)
P1=$(printf '98%08d' $RANDOM); P2=$(printf '97%08d' $RANDOM)
curl -s -X POST localhost:4001/batches/$BATCH/candidates -H "authorization: Bearer $CENTRE" -H 'content-type: text/csv' \
  --data-binary $"name,phone,attendancePct,marks,practicalPassed
Asha Rani,$P1,90,72,yes
Ravi Kumar,$P2,62,55,yes"; echo
curl -s -X POST localhost:4001/batches/$BATCH/submit -H "authorization: Bearer $CENTRE"; echo
#    (Ravi does not qualify: "attendance 62% < 75%")

# 2. Two district officers, then the state office
for T in $O1 $O2 $STATE; do
  curl -s -X POST localhost:4001/batches/$BATCH/decision -H "authorization: Bearer $T" \
    -H 'content-type: application/json' -d '{"decision":"approve"}'; echo
done

# 3. Certificates are issued (via Redis), then verify one publicly
sleep 3
CERT=$(curl -s "localhost:4002/certificates?batchId=$BATCH" -H "authorization: Bearer $STATE" | json 'd[0].certNo')
curl -s localhost:4004/verify/$CERT; echo                       # status: valid

# 4. The holder's message (WhatsApp, maybe with retries or SMS fallback; receipts take 1-10 s)
sleep 10
curl -s "localhost:4003/messages?certNo=$CERT" -H "authorization: Bearer $STATE"; echo

# 5. Cancel it, verify again
curl -s -X POST localhost:4002/certificates/$CERT/cancel -H "authorization: Bearer $STATE" \
  -H 'content-type: application/json' -d '{"reason":"demo"}'; echo
sleep 2
curl -s localhost:4004/verify/$CERT; echo                       # status: cancelled

# 6. Partner bulk check
curl -s -X POST localhost:4004/partner/verify -H 'x-api-key: demo-acme-api-key-0001' \
  -H 'content-type: application/json' -d "{\"certNos\":[\"$CERT\",\"SP-AAAAAAAAAA\"]}"; echo
```

Every response carries an `x-trace-id` header. Send your own (`-H 'x-trace-id: my-demo-1'`) on the approval
and then search the logs: `docker compose logs | grep my-demo-1`, to see it in every service.

## Stop a service and watch the others cope

```bash
docker compose stop workflow certificate notification mock-providers
curl -s localhost:4004/verify/$CERT        # verification still answers from its own database
docker compose start workflow certificate notification mock-providers

docker compose stop notification           # approve a batch now (steps 1-2 above) ...
docker compose start notification          # ... its messages are sent after the restart (events waited in Redis)

docker compose stop redis                  # /verify still answers (Postgres only); start it again after
docker compose start redis
```

Rebuild the verification read model from its event log:
`docker compose exec verification npm run rebuild`.

## Make the providers more (or less) unreliable

Failure rates are read from your shell when the container starts (defaults: WhatsApp 0.3, SMS 0.1, timeouts 0.1):

```bash
WHATSAPP_FAIL_RATE=0.5 SMS_FAIL_RATE=0 TIMEOUT_RATE=0.2 docker compose up -d mock-providers
```

Switch a provider off and on while running:

```bash
curl -s -X POST localhost:4005/admin/whatsapp/offline -H 'content-type: application/json' -d '{"offline":true}'
curl -s -X POST localhost:4005/admin/whatsapp/offline -H 'content-type: application/json' -d '{"offline":false}'
curl -s localhost:4005/admin/sent          # every message that reached a phone
curl -s -X PUT localhost:4005/partner-webhook/online -H 'content-type: application/json' -d '{"online":false}'
curl -s localhost:4005/partner-webhook/received
```
