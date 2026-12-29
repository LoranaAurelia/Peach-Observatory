import { mount } from 'svelte';
import App from './App.svelte';
import './style.css';
import { uiLocale } from '../../../packages/config/locale';
document.documentElement.lang = uiLocale;
mount(App, { target: document.getElementById('app')! });
