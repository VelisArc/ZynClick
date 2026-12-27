#!/usr/bin/env sh
set -eu

echo "Updating apt packages..."
sudo apt-get update -y

echo "Installing base packages..."
sudo apt-get install -y \
    ca-certificates \
    curl \
    git \
    jq \
    dnsutils \
    ufw

if ! command -v docker >/dev/null 2>&1; then
    echo "Installing Docker Engine..."
    curl -fsSL https://get.docker.com | sh
else
    echo "Docker already installed."
fi

echo "Ensuring Docker service is enabled..."
sudo systemctl enable docker
sudo systemctl restart docker

echo "Adding current user to docker group..."
sudo usermod -aG docker "$USER"

echo "Preparing persistent docker volume..."
docker volume inspect zynclick-ubuntu-persist >/dev/null 2>&1 || docker volume create zynclick-ubuntu-persist >/dev/null

if command -v ufw >/dev/null 2>&1; then
    echo "Configuring UFW firewall..."
    sudo ufw allow OpenSSH
    sudo ufw allow 80/tcp
    sudo ufw allow 443/tcp
    sudo ufw --force enable
fi

echo "VM setup complete."
echo "Important: logout/login once so docker group permissions apply."
echo "Next: copy the repo to the VM, create .env.aws, then run deploy/aws-vm/deploy.sh"
