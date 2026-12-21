'use strict';

const express = require('express');
const { ROLES } = require('../config/roles');

/** GET /api/v1/roles – role list for admin screens (any signed-in user). */
function rolesRoutes() {
  const router = express.Router();
  router.get('/', (req, res) => {
    res.json({
      data: Object.entries(ROLES).map(([code, r]) => ({
        code, label: r.label, description: r.description, permissions: r.permissions,
      })),
    });
  });
  return router;
}

module.exports = { rolesRoutes };
