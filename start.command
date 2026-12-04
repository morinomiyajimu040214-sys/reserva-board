#!/bin/bash
cd "$(dirname "$0")"
(sleep 2; open http://localhost:3939) &
node server.js
