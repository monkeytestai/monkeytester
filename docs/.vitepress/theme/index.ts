import DefaultTheme from 'vitepress/theme';
import './custom.css';
import BenchmarkVisuals from './components/BenchmarkVisuals.vue';

export default {
  extends: DefaultTheme,
  enhanceApp({ app }) {
    app.component('BenchmarkVisuals', BenchmarkVisuals);
  },
};
