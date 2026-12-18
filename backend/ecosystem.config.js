// pm2 config for the backend on the Windows server.
// Usage (in the backend folder):  pm2 start ecosystem.config.js   |   pm2 restart sun-product-planner-backend
// Environment variables come from .env in this folder (loaded by dotenv in src/main.ts).
module.exports = {
  apps: [
    {
      name: 'sun-product-planner-backend',
      script: 'dist/src/main.js',
      cwd: __dirname,
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      max_memory_restart: '1G',
      env: {
        NODE_ENV: 'production',
      },
      time: true,
    },
  ],
};
