import React from 'react';
import ReactDOM from 'react-dom/client';
import TeacherDesk from './TeacherDesk.jsx';
import { lockFingerPan } from './lockTouch.js';
import './index.css';

lockFingerPan();

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <TeacherDesk />
  </React.StrictMode>
);
