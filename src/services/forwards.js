// forwards.js — Which local ports each service is port-forwarded to.
//
// Built-in services use the standard ports below (moved here from Done.jsx and
// index.js, which each had their own copy). User recipes carry their own
// mapping in ports[].local, so they need no entry here.

export const BUILTIN_FORWARDS = {
  postgres:   [{ local: 5432,  remote: 5432  }],
  redis:      [{ local: 6379,  remote: 6379  }],
  mongodb:    [{ local: 27017, remote: 27017 }],
  mysql:      [{ local: 3306,  remote: 3306  }],
  minio:      [{ local: 9000,  remote: 9000  }, { local: 9001, remote: 9001 }],
  prometheus: [{ local: 9090,  remote: 9090  }],
  grafana:    [{ local: 3000,  remote: 3000  }],
  rabbitmq:   [{ local: 5672,  remote: 5672  }, { local: 15672, remote: 15672 }],
};

// getForwards — local → container port pairs for one service.
//
// @param {Object} service - a catalog entry or a recipe-backed service
// @returns {{ local: number, remote: number }[]}
export function getForwards(service) {
  if (!service.custom && BUILTIN_FORWARDS[service.id]) return BUILTIN_FORWARDS[service.id];
  return (service.ports ?? [])
    .filter(p => p.local)
    .map(p => ({ local: p.local, remote: p.containerPort }));
}
