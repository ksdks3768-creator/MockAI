import React from 'react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

class ErrorBoundary extends React.Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  declare props: Readonly<ErrorBoundaryProps>;
  state: ErrorBoundaryState = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    let friendlyMessage = 'Something went wrong while loading your workspace.';
    try {
      const parsed = JSON.parse(error.message);
      if (parsed && typeof parsed.error === 'string') {
        friendlyMessage =
          'We could not sync your account data right now. Please sign in again or reload the page.';
      }
    } catch {
      if (error.message) {
        friendlyMessage = error.message;
      }
    }
    return { hasError: true, message: friendlyMessage };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo): void {
    console.error('Application ErrorBoundary caught error:', error, errorInfo);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="h-[100dvh] w-full bg-brand-bg flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-white rounded-3xl p-8 shadow-xl border border-gray-200 text-center space-y-5">
            <h1 className="text-2xl font-bold text-brand-text-dark">
              Something went wrong
            </h1>
            <p className="text-sm text-brand-text-light">{this.state.message}</p>
            <button
              onClick={() => window.location.reload()}
              className="w-full py-3 px-6 rounded-2xl bg-brand-text-dark text-white font-bold hover:bg-black transition-colors"
            >
              Reload Application
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
