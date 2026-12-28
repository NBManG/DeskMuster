"""In the VM stderr goes to a volatile file. Keep the exception class in the journal too."""
import errno
import logging
import sys
import syslog


def watch(name):
    previous = sys.excepthook

    # Uvicorn logs bind failures then calls sys.exit(1), bypassing excepthook.
    def bind_error(record):
        if isinstance(record.msg, OSError) and record.msg.errno == errno.EADDRINUSE:
            syslog.syslog(f'guardian: {name} EADDRINUSE')
        return True

    logging.getLogger('uvicorn.error').addFilter(bind_error)

    def failed(kind, error, traceback):
        syslog.syslog(f'guardian: {name} {kind.__name__}')
        previous(kind, error, traceback)

    sys.excepthook = failed
