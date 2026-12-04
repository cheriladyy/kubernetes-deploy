### Minikube Kubernetes cluster'ı oluştur
```bash
minikube start --driver=docker --nodes=4 -p app-local 
minikube status -p app-local
kubectl get nodes
kubectl config current-context
```

### namespace oluştur
```bash
kubectl get no
kubectl create namespace application
> ya da namespace.yaml'ı uygula klasorun içinden: 
kubectl apply -f namespace.yaml
kubectl get namespaces
```

### traefik kur

```bash
# once bir contexti kontrol et:
kubectl config current-context
# context başka bir şey olsaydı:
kubectl config use-context app-local
helm repo add traefik https://traefik.github.io/charts
# Depodaki güncel chart bilgilerini indirir
helm repo update 
kubectl create namespace traefik
# kubernetes/traefik/values.yaml oluştur.
# helm ile kur
#Install the chart into the 'traefik' namespace
helm install traefik traefik/traefik \
  --namespace traefik \
  --values values.yaml

# güncelleme yapmak istediğinde: 

# helm upgrade ... her şey aynı

# podları kontrol et:

kubectl get pods -n traefik

# tabii bunu values.yaml'ın altında çalıştırman lazm yoksa yolu gireceksin
# values.yaml helm chart'ın hangi ayarlarla kurulacağını belirler. Helm chart'la da tek tek deployment.yaml, service.yaml ... yazmadan kuruyorsun

```

### basic auth secretını oluştur

```bash
kubernetes/application/secret.env tanımla
kubectl create secret generic app-secret --namespace application --from-env-file=kubernetes/application/secret.env
kubectl get secrets -n application
```

### portfolio uygulamanı kubernetes'e deploy et 

```bash
cd kubernetes/application && touch deployment.yaml service.yaml ingress.yaml

# health checks (liveness and readiness) ekle
# readinessProbe ve livenessProbe

#image'ı build et:

docker rmi app:v1 app:v2 #eski imageları sil
docker build -t app:v1 .
docker images
minikube image load app:v1 -p app-local #minikube'e yükle
kubectl apply -f deployment.yaml # deploy et deployment.yaml'ın olduğu yerden
kubectl get pods -n application
#CrashLoopBackOff hatası verdi yani container çalıştı ama kapndı daha sonra muhtemelen basic auth sorun çıkardı
kubectl logs -n application -l app=app ya da kubectl logs <pod-adı> -n application
#düzelttikten sonra yeniden build al
```

### service oluştur

```bash
#type: ClusterIP: Uygulamayı cluster içinden erişilebilir yapar.
#selector: app: app: app=app label'ına sahip Pod'ları bulur.
#port: 80: Service'in dinlediği port
#targetPort: 8080: Nginx container'ının dinlediği port.
# Traefik -> Service (80) -> Pod (8080)

kubectl apply -f kubernetes/application/service.yaml
kubectl get svc -n application
```

### ingress oluştur

```bash
kubectl apply -f kubernetes/application/ingress.yaml
kubectl get svc -n traefik
kubectl get ingress -n application
minikube ip -p app-local 
sudo vim /etc/hosts
#127.0.0.1 portfolio.local sona ekle 
kubectl port-forward -n traefik svc/traefik 8080:80
http://portfolio.local:8080

# inanılmaz bir olaymış :d
```

### kontrol

```bash
kubectl get pods -n application
kubectl get endpoints app -n application # service hangi podlara trafik gonderiyor, podların ipleri çıkacak
kubectl get pods -n application 
kubectl delete pod POD_ADI -n application # bir podu sil
#yenisi doğdu
```

### rollout deployment

```bash
#uygulamada değişiklik yap
docker build -t app:v2 .
minikube image load app:v2 -p app-local
kubectl apply -f kubernetes/application/deployment.yaml
kubectl rollout status deployment/app -n application
kubectl rollout history deployment/app -n application
kubectl rollout undo deployment/app -n application # onceki versiyona don
kubectl rollout status deployment/app -n application
```


### monitorin'i kur. Once prometheus.

```bash
cd monitoring/prometheus/values.yaml 
helm repo add prometheus-community https://prometheus-community.github.io/helm-charts
helm repo update
# sürüm seç ve sabitle: helm search repo prometheus-community/kube-prometheus-stack --versions | head

helm upgrade --install kube-prometheus-stack prometheus-community/kube-prometheus-stack \
  --namespace monitoring \
  --version <SEÇTİĞİN_SÜRÜM> \
  -f kubernetes/monitoring/prometheus/values.yaml

kubectl -n monitoring get pods
kubectl -n monitoring port-forward svc/kube-prometheus-stack-prometheus 9090:9090
http://localhost:9090

```

### Grafana

values.yaml'ı yazdın

secret oluştur:

```bash
kubectl -n monitoring create secret generic grafana-admin \
  --from-env-file=kubernetes/monitoring/prometheus/grafana-secret.env
```
upgrade et aynı chart'ı

```bash
helm upgrade --install kube-prometheus-stack prometheus-community/kube-prometheus-stack \
  --namespace monitoring \
  --version <SEÇTİĞİN_SÜRÜM> \
  -f kubernetes/monitoring/prometheus/values.yaml
```
portfolio.local için yaptığın gibi /etc/hosts dosyasına grafana.local satırını da ekle. IP portfolio.local için kullandığınla aynı olacak.

```bash
kubectl -n monitoring get pods

http://grafana.local 

kubectl -n monitoring port-forward svc/kube-prometheus-stack-grafana 3000:80

http://localhost:3000

Dashboards'ta Node Exporter dashboard'u gelecek

kubectl -n monitoring port-forward svc/kube-prometheus-stack-alertmanager 9093:9093

http://localhost:9093

watchdog alertleri goreceksin 

kubectl -n monitoring get prometheusrules #ile chart'ın oluşturduğu kuralları gör, -o yaml ile açılıyor

```

NOT:

- Deployment: Bu pod'dan N tane çalışır hangi node'da olduğu önemli değil. Pod'lar birbirinin aynısı biri ölünce yenisi gelir. Arkada ReplicaSet yönetir sen ReplicaSet'e prometheus-operator doğrudan dokunmazsın. Senin app'in, Grafana, kube-state-metrics, prometheus-operator. 

- DeamonSet: Her node'da tam bir tane çalışsın. Yeni node eklenince oraya da otomatik bir pod gelir. node-exporter her makinenin CPU/RAM/disk bilgisini o makinenin üstünden okuması gerekiyor.

- StatefulSet: Deployment gibi ama pod'ların sabit kimliği (-0, -1) ve kendine ait kalıcı diski var. Pod ölüp yeniden gelince aynı isim ve aynı diskle döner. Prometheus (...-prometheus-0), Alertmanager (...-alertmanager-0): ikisi de veri saklıyor

- /etc/hosts: Tarayıcıya http://grafana.local yaz:

    - İsim IP'ye çevrilir (DNS). Tarayıcı "grafana.local hangi IP?" diye sorar. .local gerçek internette kayıtlı bir alan adı olmadığı için hiçbir DNS sunucusu cevap vermez.
    - /etc/hosts bilgisayarının kendi küçük DNS defteri. Sistem önce buraya bakar.




### ConfigMap

- uygulama konfigürasyonlarını Dockerfile veya Deployment içine sabitlemek yerine ConfigMap üzerinden yönetiriz
- kubernetes/application/ dizininde configmap.yaml dosyası oluştur
- kubectl get configmap app-config -n application -o yaml