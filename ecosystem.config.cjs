module.exports = {
  apps: [
    {
      name: 'gwen-backend',
      cwd: './packages/backend',
      script: 'node',
      args: 'dist/server.js',
      instances: 1,
      autorestart: true,
      watch: false,
      kill_timeout: 8000,
      max_memory_restart: '1G',
      env: {
        NODE_ENV: 'production',
        PORT: 3000,
      },
    },
    {
      name: 'gwen-outbox-worker',
      cwd: './packages/backend',
      script: 'node',
      args: 'dist/outbox/worker.js',
      instances: 1,
      autorestart: true,
      watch: false,
      kill_timeout: 8000,
      max_memory_restart: '1G',
      env: {
        NODE_ENV: 'production',
      },
    },
    {
      name: 'gwen-stacy-whatsapp',
      cwd: './packages/backend',
      script: 'node',
      args: 'dist/agents/stacy_worker.js',
      instances: 1,
      autorestart: true,
      watch: false,
      kill_timeout: 8000,
      max_memory_restart: '1.5G',
      env: {
        NODE_ENV: 'production',
      },
    },
    {
      name: 'gwen-pwa',
      cwd: './packages/frontend-pwa',
      script: 'node_modules/vite/bin/vite.js',
      args: 'preview --port 4173 --host 127.0.0.1',
      instances: 1,
      autorestart: true,
      watch: false,
      env: {
        NODE_ENV: 'production',
      },
    },
  ],
};
