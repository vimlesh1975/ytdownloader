module.exports = {
  apps: [
    {
      name: 'ytdownloader',
      script: './src/server.js',
      cwd: __dirname,
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      watch: false,
      max_memory_restart: '512M',
      kill_timeout: 5000,
      shutdown_with_message: true,
      env: {
        NODE_ENV: 'production',
        PORT: 26000,
      },
    },
  ],
};

