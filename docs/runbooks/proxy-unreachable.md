# Alert: "Pair N … paused: server unreachable"

**What EMS already did:** the app server could not reach that server's KumoProxy 3 minutes in a
row, so it paused the pair. New recipients go to the other pairs; mail already queued for this
pair waits in KumoMTA (nothing is lost or bounced). When the proxy answers again for 10 minutes,
EMS resumes the pair by itself and emails you ("is reachable again and resumed").

You only need to act if it does not come back, or if you get "keeps dropping out: left paused"
(more than 3 automatic resumes in one day).

## Check

```sh
ssh ems-30                          # the server of that pair (see prod-sending-server.md)
sudo docker compose -f /opt/kumo-proxy/compose.yml ps
sudo docker compose -f /opt/kumo-proxy/compose.yml logs --tail 50
sudo ufw status                     # must allow 5000/tcp from 82.192.91.39
```

| You see                                   | Do                                                                                                   |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Cannot SSH in at all                      | Server down: Leaseweb portal → the server → power / console. Ask Leaseweb if the IP was null-routed. |
| Container not running                     | `sudo docker compose -f /opt/kumo-proxy/compose.yml up -d`                                           |
| Logs: "failed to read password auth"      | Password differs from the app server's: `sudo bash /opt/kumo-proxy/set-password.sh`                  |
| Firewall rule missing                     | Re-run `sending-server.sh` (step 2 of its runbook); it only adds what is missing                     |
| All fine on the server, still unreachable | Test from the app server (below)                                                                     |

Test the connection from the app server (prints `ok` or the error):

```sh
ssh ems-app
sudo ems compose exec -T worker node -e "require('net').connect(5000,'82.192.91.30').on('connect',()=>{console.log('ok');process.exit(0)}).on('error',(e)=>{console.log(e.code);process.exit(1)})"
```

## Resume by hand

After a flapping pause, once the cause is fixed: **Admin → Pairs → ⋯ → Resume**.
