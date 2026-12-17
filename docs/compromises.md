File explaining why some features are not complete / done :
- User root for dockerfile : could have been user Node but asks for more permissions setup and less debug capability.
- Kubernetes NetworkPolicies : add policies to restrict access to the catalog to the gateway. ClusterIP services are not exposed externally, but other workloads in the cluster can still reach them.