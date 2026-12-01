# Dead Frequency

Dead Frequency is an original two-player browser horror game set in a failing relay station. The signal reader sees a private relay order and calls it out over voice. The relay operator has 30 seconds to enter and transmit the order. The team wins by sending six signals before making three faults.

## Run locally

Requires Node.js 18 or newer. The game has no npm dependencies.

```bash
npm start
```

Open [http://localhost:8080](http://localhost:8080). Host a session, then send the six-character room code to a second player on the same server. Use separate browser tabs or devices and an external voice call. The game reconnects a refreshed tab to its role while the room exists. Rooms are stored in memory and expire after 15 minutes without activity.

## Install on Ubuntu

On Ubuntu 24.04 or later with systemd, clone this repository and run:

```bash
git clone https://github.com/Stoppedwumm-Studios/fn.git
cd fn
sudo ./install.sh
```

The installer installs Node.js from apt if needed and enables `dead-frequency.service` to start at boot. Open `http://<server-ip>:8080` from your browser. The service listens on all interfaces by default. Change `HOST` or `PORT` in `/etc/dead-frequency.env` and restart the service to apply changes. To deploy behind an HTTPS reverse proxy on the same machine, bind the game to `127.0.0.1` and proxy normal HTTP requests to it.

```bash
sudo systemctl status dead-frequency
sudo journalctl -u dead-frequency -f
sudo systemctl restart dead-frequency
```

Pull the latest changes and rerun `sudo ./install.sh` to update. The service restarts during the update, which clears active rooms.
