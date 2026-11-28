import React from 'react';
import { createRoot } from 'react-dom/client';
import { Workspace } from './Workspace.jsx';
import { createWorkspaceController } from './controller.js';
import './workspace.css';

// Storage access itself may throw in privacy mode. The controller refuses create
// if durable tab recovery cannot be saved; read-only discovery remains usable.
const storage = {
  getItem: (key) => window.sessionStorage.getItem(key),
  setItem: (key, value) => window.sessionStorage.setItem(key, value),
  removeItem: (key) => window.sessionStorage.removeItem(key),
};
createRoot(document.getElementById('root')).render(
  React.createElement(Workspace, { controller: createWorkspaceController({ storage }) }),
);
